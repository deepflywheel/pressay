/* Generated from the Discord preset. Run pnpm run generate:native-sources from the mobile directory to update. */
import UIKit

enum PressayDesignColors {
  static let background = UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 5/255, green: 6/255, blue: 9/255, alpha: 1)
      : UIColor(red: 243/255, green: 245/255, blue: 252/255, alpha: 1)
  }
  static let float = UIColor(red: 21/255, green: 24/255, blue: 34/255, alpha: 1)
  static let floatForeground = UIColor(red: 250/255, green: 252/255, blue: 255/255, alpha: 1)
  static let floatSuccess = UIColor(red: 87/255, green: 242/255, blue: 135/255, alpha: 1)
  static let floatWarning = UIColor(red: 254/255, green: 231/255, blue: 92/255, alpha: 1)
  static let floatDanger = UIColor(red: 237/255, green: 66/255, blue: 69/255, alpha: 1)
  static let accent = UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 250/255, green: 252/255, blue: 255/255, alpha: 1)
      : UIColor(red: 23/255, green: 24/255, blue: 29/255, alpha: 1)
  }
}
