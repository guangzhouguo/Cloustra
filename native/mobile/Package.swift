// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ButlerMobile",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "MobileCore", targets: ["MobileCore"]), .library(name: "MobileBrowserUI", targets: ["MobileBrowserUI"])],
    dependencies: [.package(path: "../browser")],
    targets: [.target(name: "MobileCore"), .target(name: "MobileBrowserUI", dependencies: ["MobileCore", .product(name: "BrowserCore", package: "browser")], linkerSettings: [.linkedLibrary("sqlite3", .when(platforms: [.iOS]))]), .executableTarget(name: "MobileCoreChecks", dependencies: ["MobileCore", "MobileBrowserUI", .product(name: "BrowserCore", package: "browser")], path: "Tests/MobileCoreTests")],
    swiftLanguageModes: [.v5]
)
