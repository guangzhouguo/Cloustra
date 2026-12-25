import XCTest
import UIKit

final class LayoutTests: XCTestCase {
    func testNativeLayoutAndUnavailableRoute() {
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.staticTexts["原生客户端开发中"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.otherElements["desktop-tabs"].exists)
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(app.otherElements["desktop-tabs"].exists)
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(app.otherElements["desktop-tabs"].exists)
        XCTAssertFalse(app.textFields["browser-address"].isEnabled)
        XCTAssertTrue(app.buttons["打开云舱并连接"].exists)
        XCTAssertTrue(app.buttons["打开云舱"].isEnabled)
        XCTAssertEqual(app.webViews.count, 0)
    }
}
