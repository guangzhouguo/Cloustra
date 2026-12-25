import Foundation
import CoreGraphics

/// Represents a single handwriting stroke
struct HandwritingStroke {
    /// Points that make up the stroke path
    let points: [CGPoint]

    /// Stroke color
    let color: CGColor

    /// Stroke width
    let width: CGFloat

    /// Stroke style (pen, highlighter, etc.)
    let style: StrokeStyle

    /// Optional pressure values for Apple Pencil
    let pressures: [CGFloat]?

    /// Optional altitude angles for Apple Pencil (tilt)
    let altitudeAngles: [CGFloat]?

    /// Optional azimuth unit vectors for Apple Pencil (direction)
    let azimuthVectors: [(CGFloat, CGFloat)]?
}

/// Stroke style types from Notability
enum StrokeStyle: Int {
    case pen = 3
    case highlighter = 4
    case eraser = 5

    /// Default to pen if unknown style encountered
    init(rawValue: Int) {
        switch rawValue {
        case 3: self = .pen
        case 4: self = .highlighter
        case 5: self = .eraser
        default: self = .pen
        }
    }
}
