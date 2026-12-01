#import "PressayRimeEngine.h"

#include <memory>

#include "PressayRime.h"

namespace {

NSString *Wire(const pressay::ime::Snapshot &snapshot) {
  const std::string json = snapshot.toJson();
  return [[NSString alloc] initWithBytes:json.data()
                                  length:json.size()
                                encoding:NSUTF8StringEncoding]
             ?: @"{}";
}

} // namespace

@implementation PressayRimeEngine {
  std::unique_ptr<pressay::ime::Session> _session;
}

+ (BOOL)initializeWithSharedDirectory:(NSString *)sharedDirectory
                        userDirectory:(NSString *)userDirectory {
  return pressay::ime::Session::initialize(sharedDirectory.fileSystemRepresentation,
                                           userDirectory.fileSystemRepresentation);
}

- (instancetype)initWithSchemaID:(NSString *)schemaID {
  if ((self = [super init])) {
    _session = std::make_unique<pressay::ime::Session>(std::string(schemaID.UTF8String ?: ""));
  }
  return self;
}

- (NSString *)snapshot {
  return Wire(_session->snapshot());
}
- (NSString *)type:(unichar)letter {
  return Wire(_session->type(letter < 0x80 ? static_cast<char>(letter) : '\0'));
}
- (NSString *)backspace {
  return Wire(_session->backspace());
}
- (NSString *)confirm {
  return Wire(_session->confirm());
}
- (NSString *)selectAtIndex:(NSInteger)index {
  return Wire(_session->select(static_cast<int>(index)));
}
- (NSString *)commitRaw {
  return Wire(_session->commitRaw());
}
- (NSString *)changePage:(BOOL)backward {
  return Wire(_session->changePage(backward));
}
- (NSString *)clear {
  return Wire(_session->clear());
}

@end
