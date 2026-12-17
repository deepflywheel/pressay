# Mobile acceptance host contract

The mobile cases in this directory are shared by the iPhone, Android and HarmonyOS runners. A case only talks to the `host` object described here; each platform's host module implements it with its own driver (the on-device XCUITest driver, adb, hdc).

Rules for every method:

- A method that cannot work on a platform is left out and the reason is put in `host.limits.<name>` (a Chinese sentence, shown in the report). A case checks `host.limits` first and marks the criteria it cannot judge as not judged with that reason. A missing capability never turns into a pass.
- Elements are addressed by what a person sees: an accessibility label or visible text. `label` arguments match by inclusion, because a button's label may carry a mode prefix or a state description.
- Methods return plain data. A tap that finds nothing returns `{ ok: false, error }`; it does not throw. Opening a screen that never appears throws.

## Shape

```text
host.platform                 'ios' | 'android' | 'harmony'
host.labels                   { START, STOP, CANCEL, COMMAND }  labels of the voice surface
host.limits                   { [capability]: reason }          capabilities this platform lacks
host.screenshot()             image bytes or null
host.screenshotExtension      'png' | 'jpeg'
host.clientKinds              client kinds of the installed Pressay builds, e.g. ['pressay-harmony']
host.policy                   the development backend's client version policy (set by the runner with
                              --policy-db <postgres container>; mobile/policy.mjs)
  read(kinds)                 { [kind]: { minimumVersion, recommendedVersion } }
  write(kind, line)           replaces one kind's line

host.speech
  render(text)                { file, seconds }   offline speech, nothing is played
  silence(seconds)            { file, seconds }
  load(file)                  the file becomes what the app captures from the next recording on

host.keyboard                 the Pressay keyboard in whatever application is in front
  labels()                    labels and visible texts on the keyboard, top bar hints included
  has(label)                  boolean
  tap(label)                  { ok, error? }
  hold(label, options)        press and hold a button; options: { seconds = 1, slideTo?, release = 'on' | 'outside' }
                              slideTo is the label of the block to slide to before releasing;
                              returns { ok, during: labels seen while the finger was down }
  keys(sequence)              taps key caps of the typing surface in order, e.g. ['n','i','space']
  surface(name)               switches to 'voice' or 'typing'
  selected()                  glyph of the selected typing keyboard on the switch bar ('拼', 'EN', ...),
                              null on the voice face
  swipe(direction)            one horizontal swipe on the keyboard, 'left' | 'right' (finger direction);
                              starts on the hint above the talk button on the voice face (touches on the
                              talk button never switch), on the space bar otherwise

host.target                   the primary external application: one plain multi-line text body
  open()                      a new empty draft, focused, with the voice surface showing
  text()                      the draft's text
  type(ascii)                 types ASCII text at the caret
  key(name)                   'return' | 'delete' | 'end' | 'home'
  select(what)                'all' | { paragraph: n } | { from, length }   characters, not bytes
  caret(position)             'end' | { paragraph: n, offset }
  paste()                     pastes the device clipboard at the caret
  focus()                     brings the draft back to the front with its keyboard up

host.other                    a second external application with the same open(), text(), focus()
host.fields                   an application with special fields
  open(kind)                  'password' | 'phone' | 'plain'; focuses that field

host.app                      the Pressay application
  open()                      brings it to the front (cold start when not running)
  kill()                      force-stops it; `swipeAway()` removes it from recents where that differs
  foreground()                boolean: Pressay is the application in front
  labels()                    labels and visible texts on screen
  has(text)                   boolean
  tap(text)                   { ok, error? }
  fill(field, value)          types into the field with that label or placeholder
  back()                      one step back
  tab(name)                   opens a bottom tab by its visible name
  rowAction(row, action)      swipes the list row whose label contains `row` left and taps the revealed
                              action ('复制', '复制结果', '更多'); { ok, error? }
  tapInRow(row, action)       taps the action of a row on the keyboards page in edit mode ('移除')
  drag(name, onto)            drags a keyboards-page row by its handle onto another row
  history(limit)              texts of the newest history entries, newest first
  dictionary()                the words listed on the dictionary screen
  usage()                     { words, used, limit, approximate? } numbers read from the home and account screens;
                              approximate is true when the total is shown abbreviated

host.device
  home()                      to the home screen
  network(mode)               'online' | 'offline': the app's path to the development backend; Android
                              also turns airplane mode on (USB adb stays) so direct provider links drop
  permission(name, state)     'microphone' | 'notifications', 'granted' | 'revoked'
  lock() / unlock()
  inputMethod(name)           'pressay' | 'system'
  install(file, options)      installs a package; options: { replace }
  version()                   { name, build } of the installed Pressay
  clipboard()                 the device clipboard text
  openedUrl()                 the URL of the page or store the app opened last, or null
  occupyMicrophone() / releaseMicrophone()
                              another application takes and gives back the microphone (D9); { ok, error? }
```

A case treats a capability that is neither implemented nor listed in `host.limits` as not judged
with the reason "本平台宿主尚未实现 …" (mobile/cases-more.mjs), so a host can add methods one by one.

## Speech

Speech is a WAV file the Debug build substitutes for microphone samples. It proves nothing about the real microphone: permission prompts, interruptions by another recorder, and the microphone indicator stay with the real-microphone smoke run, and cases mark those criteria as not judged.
