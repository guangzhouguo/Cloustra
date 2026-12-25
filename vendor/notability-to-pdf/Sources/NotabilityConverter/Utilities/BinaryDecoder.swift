import Foundation
import CoreGraphics

/// Utility for decoding binary data from Notability's packed formats
class BinaryDecoder {

    /// Decode an array of CGPoints from binary float data
    /// Data format: [x1, y1, x2, y2, x3, y3, ...]
    static func decodePoints(from data: Data) -> [CGPoint] {
        guard !data.isEmpty else { return [] }

        var points: [CGPoint] = []
        data.withUnsafeBytes { buffer in
            let floats = buffer.bindMemory(to: Float.self)
            for i in stride(from: 0, to: floats.count - 1, by: 2) {
                let point = CGPoint(
                    x: CGFloat(floats[i]),
                    y: CGFloat(floats[i + 1])
                )
                points.append(point)
            }
        }
        return points
    }

    /// Decode an array of Int32 values from binary data
    static func decodeInt32Array(from data: Data) -> [Int] {
        guard !data.isEmpty else { return [] }

        var values: [Int] = []
        data.withUnsafeBytes { buffer in
            let ints = buffer.bindMemory(to: Int32.self)
            values = ints.map { Int($0) }
        }
        return values
    }

    /// Decode an array of Float values from binary data
    static func decodeFloatArray(from data: Data) -> [CGFloat] {
        guard !data.isEmpty else { return [] }

        var values: [CGFloat] = []
        data.withUnsafeBytes { buffer in
            let floats = buffer.bindMemory(to: Float.self)
            values = floats.map { CGFloat($0) }
        }
        return values
    }

    /// Decode stroke colours. Two encodings, told apart by how many words there are per
    /// stroke: one packed 0xAARRGGBB word, or three floats (r, g, b) in 0...1.
    ///
    /// Sniffing the format by testing whether the first word is NaN does NOT work: a packed
    /// black (0xff000000) reinterpreted as a Float is -1.7e38, a perfectly ordinary number.
    /// Every packed colour therefore fell through to the float path, which read the bit
    /// pattern as an absurd component value and clamped it to black — losing every pen
    /// colour in the note.
    static func decodeColors(from data: Data, strokeCount: Int) -> [CGColor] {
        guard !data.isEmpty, strokeCount > 0 else { return [] }
        let words = data.count / 4

        if words == strokeCount {
            return decodePackedColors(from: data)
        }

        var colors: [CGColor] = []
        data.withUnsafeBytes { buffer in
            let floats = buffer.bindMemory(to: Float.self)
            for i in stride(from: 0, to: floats.count - 2, by: 3) {
                let r = CGFloat(floats[i]), g = CGFloat(floats[i + 1]), b = CGFloat(floats[i + 2])
                guard r.isFinite, g.isFinite, b.isFinite else { continue }
                if let color = CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(),
                                       components: [r, g, b, 1.0]) {
                    colors.append(color)
                }
            }
        }
        return colors
    }

    /// Decode colours packed one per stroke as 0xAABBGGRR — red in the low byte.
    /// Verified against Notability's own renders: a stroke Notability draws blue is
    /// 0xff770312, which is (0x12, 0x03, 0x77) = dark blue this way round, and a
    /// nonsensical dark red the other.
    private static func decodePackedColors(from data: Data) -> [CGColor] {
        var colors: [CGColor] = []
        data.withUnsafeBytes { buffer in
            let uints = buffer.bindMemory(to: UInt32.self)
            for i in 0..<uints.count {
                let packed = UInt32(littleEndian: uints[i])
                let a = CGFloat((packed >> 24) & 0xFF) / 255.0
                let b = CGFloat((packed >> 16) & 0xFF) / 255.0
                let g = CGFloat((packed >> 8) & 0xFF) / 255.0
                let r = CGFloat(packed & 0xFF) / 255.0

                if let color = CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(),
                                       components: [r, g, b, a]) {
                    colors.append(color)
                }
            }
        }
        return colors
    }

    /// Decode stroke styles. `curvesstyles` packs ONE BYTE per stroke (values 3=pen,
    /// 4=highlighter, 5=eraser) — reading it as Int32 yields a quarter of the styles and
    /// silently truncates the note's ink in `buildStrokes`.
    static func decodeStrokeStyles(from data: Data) -> [StrokeStyle] {
        data.map { StrokeStyle(rawValue: Int($0)) }
    }

    /// Split points array into separate strokes based on point counts
    /// - Parameters:
    ///   - points: All points from all strokes
    ///   - counts: Number of points in each stroke
    /// - Returns: Array of point arrays, one per stroke
    static func splitPoints(_ points: [CGPoint], counts: [Int]) -> [[CGPoint]] {
        var result: [[CGPoint]] = []
        var offset = 0

        for count in counts {
            guard offset + count <= points.count else {
                break
            }
            let strokePoints = Array(points[offset..<(offset + count)])
            result.append(strokePoints)
            offset += count
        }

        return result
    }

    /// Build HandwritingStroke objects from decoded binary data
    /// - Parameters:
    ///   - allPoints: All points from all strokes
    ///   - pointCounts: Number of points per stroke
    ///   - colors: Color for each stroke
    ///   - widths: Width for each stroke
    ///   - styles: Style for each stroke
    ///   - pressures: Optional pressure values (Apple Pencil)
    ///   - altitudes: Optional altitude angles (Apple Pencil)
    ///   - azimuths: Optional azimuth vectors (Apple Pencil)
    /// - Returns: Array of HandwritingStroke objects
    static func buildStrokes(
        allPoints: [CGPoint],
        pointCounts: [Int],
        colors: [CGColor],
        widths: [CGFloat],
        styles: [StrokeStyle],
        pressures: [CGFloat]? = nil,
        altitudes: [CGFloat]? = nil,
        azimuths: [(CGFloat, CGFloat)]? = nil
    ) -> [HandwritingStroke] {
        let strokePoints = splitPoints(allPoints, counts: pointCounts)

        var strokes: [HandwritingStroke] = []
        for i in 0..<strokePoints.count {
            // A short widths/styles array must never drop strokes — fall back to a
            // sensible default for the stroke rather than discarding the rest of the note.
            let color = colors.isEmpty ? CGColor(red: 0, green: 0, blue: 0, alpha: 1) : colors[min(i, colors.count - 1)]
            let width = i < widths.count ? widths[i] : (widths.last ?? 1.5)
            let style = i < styles.count ? styles[i] : .pen

            let stroke = HandwritingStroke(
                points: strokePoints[i],
                color: color,
                width: width,
                style: style,
                pressures: nil, // TODO: Extract per-stroke pressures
                altitudeAngles: nil,
                azimuthVectors: nil
            )
            strokes.append(stroke)
        }

        return strokes
    }
}
