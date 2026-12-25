// Reports prerequisites; never installs Xcode, edits trust, or enables a VPN.
import {spawnSync} from 'node:child_process';
const result=spawnSync('xcodebuild',['-showsdks'],{encoding:'utf8'});
if(result.status!==0||!result.stdout.includes('iphoneos')||!result.stdout.includes('iphonesimulator')){
 console.error('尚不能构建 iPhone/iPad：当前缺少完整 Xcode 的 iOS SDK 和模拟器。请先通过 Apple 官方渠道安装兼容的完整 Xcode，再选择对应 Developer 目录。');
 console.error('共享 Swift/macOS 检查通过不代表 iOS 编译或真机验收通过。');
 process.exitCode=2;
}else{
 console.log('已找到 iOS SDK 和模拟器。设备安装仍需单独检查签名、系统网络扩展和真机验收。');
 console.log('xcodebuild -project native/mobile/ButlerMobile.xcodeproj -scheme ButlerMobile -sdk iphonesimulator -configuration Debug -derivedDataPath native/mobile/DerivedData build CODE_SIGNING_ALLOWED=NO');
}
