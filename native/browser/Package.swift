// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ButlerBrowser",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [.library(name: "BrowserCore", targets: ["BrowserCore"]), .executable(name: "BrowserProbe", targets: ["BrowserProbe"]), .executable(name: "ButlerBrowserDev", targets: ["ButlerBrowserDev"])],
    targets: [.target(name: "BrowserCore"), .executableTarget(name: "BrowserProbe", dependencies: ["BrowserCore"]), .executableTarget(name: "ButlerBrowserDev", dependencies: ["BrowserCore"])],
    swiftLanguageModes: [.v5]
)
