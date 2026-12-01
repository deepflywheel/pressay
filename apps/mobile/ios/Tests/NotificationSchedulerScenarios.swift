import Foundation

/// Same input and expectations as TypeScript and Kotlin, no test runtime dependencies introduced.
func checkNotificationSchedulerScenarios(_ path: String) throws {
  let data = try Data(contentsOf: URL(fileURLWithPath: path))
  let cases = try JSONSerialization.jsonObject(with: data) as! [[String: Any]]
  for scenario in cases {
    let scheduler = PressayNotificationScheduler<String>()
    var tokens: [String: Int] = [:]
    for event in scenario["events"] as! [[String: Any]] {
      let now = (event["at"] as! NSNumber).doubleValue
      scheduler.advance(now)
      switch event["op"] as! String {
      case "post":
        let content = event["content"] as! String
        tokens[content] = scheduler.post(key: event["key"] as! String, fifo: event["fifo"] as! Bool,
                                         priority: event["priority"] as! Int, durationMs: (event["duration"] as? NSNumber)?.doubleValue,
                                         content: content, now: now)
      case "remove": scheduler.remove(key: event["key"] as! String, now: now)
      case "removeToken": scheduler.remove(id: tokens[event["token"] as! String]!, now: now)
      case "update":
        let key = event["key"] as! String
        let token = scheduler.entry(key: key)!.id
        precondition(scheduler.update(key: key, content: event["content"] as! String, now: now))
        precondition(scheduler.entry(key: key)?.id == token)
      case "visible": scheduler.setVisible(event["visible"] as! Bool, now: now)
      case "clear": scheduler.clear(now: now)
      case "tick": break
      default: preconditionFailure("未知通知测试事件")
      }
      let expected = event["expected"] as? String
      precondition(scheduler.current?.content == expected, "\(scenario["name"]!) @ \(now): \(scheduler.current?.content ?? "nil") != \(expected ?? "nil")")
    }
  }
}
