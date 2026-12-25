import Foundation
import MobileCore

func proxyParserChecks() throws {
    // A fragmented CONNECT and bytes arriving in the same read must not lose
    // the TLS prefix. No proxy credential may be passed into that byte stream.
    let auth = "Basic " + Data("butler:fixture".utf8).base64EncodedString()
    var parser = ConnectRequestDecoder(authorization: auth)
    try equal(try parser.append(Data("CONNECT example.com:443 HTTP/1.1\r\nProxy-Author".utf8)), nil)
    let prefix = Data([0x16, 0x03, 0x01, 0, 0xff])
    let request = try parser.append(Data("ization: \(auth)\r\nHost: example.com:443\r\n\r\n".utf8) + prefix)
    try equal(request?.host, "example.com"); try equal(request?.port, 443)
    try equal(request?.prefix, prefix)
    for text in [
        "CONNECT example.com:443 HTTP/1.1\r\n\r\n",
        "CONNECT example.com:443 HTTP/1.1\r\nProxy-Authorization: wrong\r\n\r\n",
        "CONNECT example.com:443 HTTP/1.1\r\nProxy-Authorization: \(auth)\r\nProxy-Authorization: \(auth)\r\n\r\n",
        "CONNECT user@example.com:443 HTTP/1.1\r\nProxy-Authorization: \(auth)\r\n\r\n",
        "CONNECT example.com:22 HTTP/1.1\r\nProxy-Authorization: \(auth)\r\n\r\n",
        "CONNECT example.com:443/path HTTP/1.1\r\nProxy-Authorization: \(auth)\r\n\r\n",
        "GET https://example.com/ HTTP/1.1\r\nProxy-Authorization: \(auth)\r\n\r\n",
        "CONNECT example.com:443 HTTP/1.1\r\nTransfer-Encoding: chunked\r\nProxy-Authorization: \(auth)\r\n\r\n",
        "CONNECT example.com:443 HTTP/1.1\r\nContent-Length: 5\r\nProxy-Authorization: \(auth)\r\n\r\n"
    ] {
        var invalid = ConnectRequestDecoder(authorization: auth)
        try throwsError(invalid.append(Data(text.utf8)))
    }
    var bounded = ConnectRequestDecoder(authorization: auth)
    try throwsError(bounded.append(Data(repeating: 65, count: 16385)))
    var ipv6 = ConnectRequestDecoder(authorization: auth)
    let six = try ipv6.append(Data("CONNECT [2001:db8::1]:80 HTTP/1.1\r\nProxy-Authorization: \(auth)\r\n\r\n".utf8))
    try equal(six?.host, "2001:db8::1"); try equal(six?.port, 80)
    print("PASS fragmented authenticated CONNECT, TLS prefix and malformed input rejection")
}
