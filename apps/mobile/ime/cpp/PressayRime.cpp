#include "PressayRime.h"

#include <rime_api.h>

namespace pressay::ime {
namespace {

// X11 keysym: The key encoding for librime. Letters and apostrophes are represented as ASCII code
// points.
constexpr int kBackSpace = 0xff08;

RimeApi *api() {
  static RimeApi *const instance = rime_get_api();
  return instance;
}

void appendJsonString(std::string &out, const std::string &value) {
  static const char *const kHex = "0123456789abcdef";
  out.push_back('"');
  for (const char raw : value) {
    const auto c = static_cast<unsigned char>(raw);
    switch (c) {
    case '"':
      out += "\\\"";
      break;
    case '\\':
      out += "\\\\";
      break;
    case '\n':
      out += "\\n";
      break;
    case '\r':
      out += "\\r";
      break;
    case '\t':
      out += "\\t";
      break;
    default:
      if (c < 0x20) {
        out += "\\u00";
        out.push_back(kHex[c >> 4]);
        out.push_back(kHex[c & 0xf]);
      } else {
        out.push_back(raw);
      }
    }
  }
  out.push_back('"');
}

} // namespace

std::string Snapshot::toJson() const {
  std::string out = "{\"ready\":";
  out += ready ? "true" : "false";
  out += ",\"input\":";
  appendJsonString(out, input);
  out += ",\"preedit\":";
  appendJsonString(out, preedit);
  out += ",\"candidates\":[";
  for (size_t i = 0; i < candidates.size(); ++i) {
    if (i > 0)
      out.push_back(',');
    out += "{\"text\":";
    appendJsonString(out, candidates[i].text);
    out += ",\"comment\":";
    appendJsonString(out, candidates[i].comment);
    out.push_back('}');
  }
  out += "],\"pageNo\":" + std::to_string(pageNo);
  out += ",\"isLastPage\":";
  out += isLastPage ? "true" : "false";
  out += ",\"highlighted\":" + std::to_string(highlighted);
  out += ",\"commit\":";
  appendJsonString(out, commit);
  out.push_back('}');
  return out;
}

bool Session::initialize(const std::string &sharedDir, const std::string &userDir) {
  static std::once_flag once;
  static bool ready = false;
  // Librime copies the path in the setup; here, the string is still alive until the process ends,
  // without worrying about implementation details.
  static std::string shared, user, build;
  std::call_once(once, [&] {
    RimeApi *rime = api();
    if (rime == nullptr)
      return;
    shared = sharedDir;
    user = userDir;
    build = sharedDir + "/build";
    RimeTraits traits{};
    RIME_STRUCT_INIT(RimeTraits, traits);
    traits.shared_data_dir = shared.c_str();
    traits.user_data_dir = user.c_str();
    // The compiled output is only accessible through the package directory: both the
    // preconfiguration and temporary storage points refer to it. It will not be looked for or
    // written to elsewhere during runtime.
    traits.prebuilt_data_dir = build.c_str();
    traits.staging_dir = build.c_str();
    traits.distribution_name = "Pressay";
    traits.distribution_code_name = "pressay";
    traits.distribution_version = "1";
    traits.app_name = "rime.pressay";
    rime->setup(&traits);
    rime->initialize(&traits);
    // Deliberately not to trigger start_maintenance and deploy: Extended plans never compile
    //.
    ready = true;
  });
  return ready;
}

Session::Session(const std::string &schemaId) {
  RimeApi *rime = api();
  if (rime == nullptr)
    return;
  RimeSessionId created = rime->create_session();
  if (created == 0)
    return;
  if (!rime->select_schema(created, schemaId.c_str())) {
    rime->destroy_session(created);
    return;
  }
  session_ = created;
}

Session::~Session() {
  if (session_ != 0)
    api()->destroy_session(session_);
}

Snapshot Session::snapshot() {
  std::lock_guard<std::mutex> lock(mutex_);
  return read({});
}

Snapshot Session::type(char letter) {
  std::lock_guard<std::mutex> lock(mutex_);
  const bool accepted = (letter >= 'a' && letter <= 'z') || letter == '\'';
  if (session_ != 0 && accepted)
    api()->process_key(session_, letter, 0);
  return read(takeCommit());
}

Snapshot Session::backspace() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (session_ != 0) {
    const char *input = api()->get_input(session_);
    if (input != nullptr && input[0] != '\0')
      api()->process_key(session_, kBackSpace, 0);
  }
  return read(takeCommit());
}

Snapshot Session::confirm() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (session_ == 0)
    return read({});
  Snapshot current = read({});
  if (!current.composing())
    return current;
  if (current.candidates.empty()) {
    api()->clear_composition(session_);
    return read(current.input);
  }
  api()->select_candidate_on_current_page(session_, static_cast<size_t>(current.highlighted));
  return read(takeCommit());
}

Snapshot Session::select(int index) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (session_ != 0 && index >= 0) {
    api()->select_candidate_on_current_page(session_, static_cast<size_t>(index));
  }
  return read(takeCommit());
}

Snapshot Session::commitRaw() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (session_ == 0)
    return read({});
  const char *input = api()->get_input(session_);
  std::string raw = input == nullptr ? std::string() : std::string(input);
  api()->clear_composition(session_);
  return read(raw);
}

Snapshot Session::changePage(bool backward) {
  std::lock_guard<std::mutex> lock(mutex_);
  if (session_ != 0)
    api()->change_page(session_, backward ? True : False);
  return read({});
}

Snapshot Session::clear() {
  std::lock_guard<std::mutex> lock(mutex_);
  if (session_ != 0)
    api()->clear_composition(session_);
  return read({});
}

std::string Session::takeCommit() {
  if (session_ == 0)
    return {};
  RimeCommit commit{};
  RIME_STRUCT_INIT(RimeCommit, commit);
  if (!api()->get_commit(session_, &commit))
    return {};
  std::string text = commit.text == nullptr ? std::string() : std::string(commit.text);
  api()->free_commit(&commit);
  return text;
}

Snapshot Session::read(std::string commit) {
  Snapshot result;
  result.commit = std::move(commit);
  if (session_ == 0)
    return result;
  result.ready = true;
  const char *input = api()->get_input(session_);
  if (input != nullptr)
    result.input = input;
  RimeContext context{};
  RIME_STRUCT_INIT(RimeContext, context);
  if (!api()->get_context(session_, &context))
    return result;
  if (context.composition.preedit != nullptr)
    result.preedit = context.composition.preedit;
  result.pageNo = context.menu.page_no;
  result.isLastPage = context.menu.is_last_page != 0;
  result.highlighted = context.menu.highlighted_candidate_index;
  result.candidates.reserve(static_cast<size_t>(context.menu.num_candidates));
  for (int i = 0; i < context.menu.num_candidates; ++i) {
    const RimeCandidate &entry = context.menu.candidates[i];
    result.candidates.push_back(Candidate{
        entry.text == nullptr ? std::string() : std::string(entry.text),
        entry.comment == nullptr ? std::string() : std::string(entry.comment),
    });
  }
  api()->free_context(&context);
  return result;
}

} // namespace pressay::ime
