import Foundation
import CoreGraphics

/// Represents an embedded image in a Notability note
struct ImageObject {
    /// Path to the image file (relative to .nbn bundle)
    let relativePath: String

    /// Absolute path to the image file
    let path: URL

    /// Position and size within the document
    let bounds: CGRect

    /// Document page number where image appears (1-based)
    let documentPageNumber: Int

    /// Z-index for layering
    let zIndex: Int

    /// Optional caption text (drawn centered below the image, as Notability does)
    let caption: String?

    /// Caption style recorded on the media object
    let captionFont: TextFont?
    let captionColor: CGColor?

    /// Unscaled content size
    let unscaledSize: CGSize
}
