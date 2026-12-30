use std::fs;
use std::io::{BufReader, Cursor};
use std::path::Path;

use base64::{engine::general_purpose, Engine as _};
use exif::{In, Reader as ExifReader, Tag};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::metadata::Orientation as ImageOrientation;
use image::ImageDecoder;
use image::ImageReader;
use image::{ColorType, DynamicImage, GenericImageView, ImageFormat};
use napi::bindgen_prelude::{Buffer, Uint8Array};
use napi::{Error, Status};
use napi_derive::napi;
use walkdir::WalkDir;
use webp::{Encoder as WebpEncoder, PixelLayout, WebPEncodingError};

use crate::utils::{calculate_target_size, map_image_error};

/// Quality used for lossy encoding (JPEG and WebP) when the caller does not provide one.
const DEFAULT_QUALITY: u8 = 80;

/// Read EXIF orientation from raw image bytes (JPEG, etc.) when present.
/// Returns None if no valid orientation tag is found.
fn orientation_from_exif_bytes(bytes: &[u8]) -> Option<ImageOrientation> {
  let mut reader = BufReader::new(Cursor::new(bytes));
  let exif = ExifReader::new().read_from_container(&mut reader).ok()?;
  let field = exif.get_field(Tag::Orientation, In::PRIMARY)?;
  let v = field.value.get_uint(0)?;
  ImageOrientation::from_exif(v as u8)
}

/// Load an image from bytes and apply EXIF orientation so the image is displayed correctly
/// (no sideways or upside-down output when re-encoding to WebP or other formats).
/// Uses the exif crate to read orientation when the decoder does not provide it.
pub(crate) fn load_image_with_orientation(bytes: &[u8]) -> Result<DynamicImage, image::ImageError> {
  let reader = ImageReader::new(Cursor::new(bytes))
    .with_guessed_format()
    .map_err(image::ImageError::IoError)?;
  let mut decoder = reader.into_decoder()?;

  // Try to get orientation from decoder first (more reliable integration)
  let orientation = if let Ok(orientation) = decoder.orientation() {
    orientation
  } else {
    // If decoder fails or returns None, fall back to manual EXIF reading
    orientation_from_exif_bytes(bytes).unwrap_or(ImageOrientation::NoTransforms)
  };

  let mut img = DynamicImage::from_decoder(decoder)?;
  img.apply_orientation(orientation);
  Ok(img)
}

/// Load an image from a file path and apply EXIF orientation.
fn load_image_with_orientation_from_path(path: &Path) -> Result<DynamicImage, image::ImageError> {
  let bytes = fs::read(path).map_err(image::ImageError::IoError)?;
  let reader = ImageReader::new(Cursor::new(&bytes))
    .with_guessed_format()
    .map_err(image::ImageError::IoError)?;
  let mut decoder = reader.into_decoder()?;

  // Try to get orientation from decoder first
  let orientation = if let Ok(orientation) = decoder.orientation() {
    orientation
  } else {
    // Fall back to manual EXIF reading if decoder doesn't provide it
    orientation_from_exif_bytes(&bytes).unwrap_or(ImageOrientation::NoTransforms)
  };

  let mut img = DynamicImage::from_decoder(decoder)?;
  img.apply_orientation(orientation);
  Ok(img)
}

/// Load an image from a file path, mapping failures to a NAPI error that names the file.
fn open_image_file(path: &str) -> napi::Result<DynamicImage> {
  load_image_with_orientation_from_path(Path::new(path)).map_err(|e| {
    Error::new(
      Status::InvalidArg,
      format!("Failed to open image file '{path}': {e}"),
    )
  })
}

/// Load an image from a Base64 string.
fn load_image_from_base64(base64: &str) -> napi::Result<DynamicImage> {
  let bytes = general_purpose::STANDARD
    .decode(base64)
    .map_err(|e| Error::new(Status::InvalidArg, format!("Failed to decode Base64: {e}")))?;
  load_image_with_orientation(&bytes).map_err(map_image_error)
}

/// Resolve an optional user-provided quality to a value in 1-100.
fn resolve_quality(quality: Option<u8>) -> u8 {
  quality.unwrap_or(DEFAULT_QUALITY).clamp(1, 100)
}

/// Convert any supported image format (PNG, JPEG, …) to lossy WebP.
///
/// This mirrors the behavior of the Transformer example on the NAPI-RS homepage:
/// it decodes the image from memory and re-encodes it as WebP in memory.
///
/// **Input:** Buffer (Uint8Array) - Binary image data in memory
///
/// `quality` is the WebP quality (1-100, default 80).
#[napi]
pub fn image_to_webp(bytes: Uint8Array, quality: Option<u8>) -> napi::Result<Buffer> {
  let img = load_image_with_orientation(&bytes).map_err(map_image_error)?;
  Ok(encode_to_webp(&img, resolve_quality(quality))?.into())
}

/// Convert an image file to lossy WebP format.
///
/// **Input:** File path (String) - Path to the image file on disk
///
/// `quality` is the WebP quality (1-100, default 80).
#[napi]
pub fn image_to_webp_from_file(path: String, quality: Option<u8>) -> napi::Result<Buffer> {
  let img = open_image_file(&path)?;
  Ok(encode_to_webp(&img, resolve_quality(quality))?.into())
}

/// Convert a Base64-encoded image to lossy WebP format.
///
/// **Input:** Base64 string (String) - Base64-encoded image data
///
/// `quality` is the WebP quality (1-100, default 80).
#[napi]
pub fn image_to_webp_from_base64(base64: String, quality: Option<u8>) -> napi::Result<Buffer> {
  let img = load_image_from_base64(&base64)?;
  Ok(encode_to_webp(&img, resolve_quality(quality))?.into())
}

/// Optimize an image: resize and/or compress.
///
/// Options:
/// - `max_width`: Maximum width in pixels (0 = no limit)
/// - `max_height`: Maximum height in pixels (0 = no limit)
/// - `quality`: Lossy quality (1-100, default 80), used for JPEG and WebP
/// - `format`: Output format ("jpeg", "png" or "webp"; "auto" and any other value produce PNG)
#[napi(object)]
#[derive(Default)]
pub struct ImageOptimizeOptions {
  pub max_width: Option<u32>,
  pub max_height: Option<u32>,
  pub quality: Option<u8>,
  pub format: Option<String>,
}

/// Optimize an image from a buffer.
///
/// **Input:** Buffer (Uint8Array) - Binary image data in memory
#[napi]
pub fn optimize_image(
  bytes: Uint8Array,
  options: Option<ImageOptimizeOptions>,
) -> napi::Result<Buffer> {
  let img = load_image_with_orientation(&bytes).map_err(map_image_error)?;
  resize_and_encode(img, options.unwrap_or_default())
}

/// Optimize an image from a file path.
///
/// **Input:** File path (String) - Path to the image file on disk
#[napi]
pub fn optimize_image_from_file(
  path: String,
  options: Option<ImageOptimizeOptions>,
) -> napi::Result<Buffer> {
  resize_and_encode(open_image_file(&path)?, options.unwrap_or_default())
}

/// Optimize an image from a Base64-encoded string.
///
/// **Input:** Base64 string (String) - Base64-encoded image data
#[napi]
pub fn optimize_image_from_base64(
  base64: String,
  options: Option<ImageOptimizeOptions>,
) -> napi::Result<Buffer> {
  resize_and_encode(
    load_image_from_base64(&base64)?,
    options.unwrap_or_default(),
  )
}

/// Shared implementation of the `optimize_image*` functions.
fn resize_and_encode(img: DynamicImage, opts: ImageOptimizeOptions) -> napi::Result<Buffer> {
  let (orig_w, orig_h) = img.dimensions();
  let max_w = opts.max_width.unwrap_or(0);
  let max_h = opts.max_height.unwrap_or(0);

  let resized = if (max_w > 0 && orig_w > max_w) || (max_h > 0 && orig_h > max_h) {
    let max_side = if max_w > 0 && max_h > 0 {
      // Both constraints: use the smaller of the two to fit within both
      max_w.min(max_h)
    } else {
      // Only one constraint is set, the other is 0
      max_w.max(max_h)
    };

    let (final_w, final_h) = calculate_target_size(orig_w, orig_h, max_side);
    img.resize_exact(final_w, final_h, FilterType::Lanczos3)
  } else {
    img
  };

  let quality = resolve_quality(opts.quality);

  let out = match opts.format.as_deref() {
    Some("jpeg" | "jpg") => encode_to_jpeg(resized, quality).map_err(map_image_error)?,
    Some("webp") => encode_to_webp(&resized, quality)?,
    _ => {
      let mut out = Vec::new();
      resized
        .write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .map_err(map_image_error)?;
      out
    }
  };

  Ok(out.into())
}

pub(crate) fn encode_to_jpeg(img: DynamicImage, quality: u8) -> Result<Vec<u8>, image::ImageError> {
  let (w, h) = img.dimensions();
  let rgb = img.to_rgb8();

  let mut jpeg_bytes = Vec::new();
  {
    let mut cursor = Cursor::new(&mut jpeg_bytes);
    let mut encoder = JpegEncoder::new_with_quality(&mut cursor, quality);
    encoder.encode(&rgb, w, h, ColorType::Rgb8.into())?;
  }

  Ok(jpeg_bytes)
}

/// Encode an image as lossy WebP with libwebp.
///
/// The `image` crate only ships a lossless WebP encoder, which produces files larger than the
/// source for photos. The alpha channel, when present, is kept.
fn encode_to_webp(img: &DynamicImage, quality: u8) -> napi::Result<Vec<u8>> {
  let (w, h) = img.dimensions();

  // libwebp only accepts 8-bit RGB(A): borrow when possible, convert otherwise.
  let encoded = match img {
    DynamicImage::ImageRgb8(rgb) => encode_webp_pixels(rgb, PixelLayout::Rgb, w, h, quality),
    DynamicImage::ImageRgba8(rgba) => encode_webp_pixels(rgba, PixelLayout::Rgba, w, h, quality),
    _ if img.color().has_alpha() => {
      encode_webp_pixels(&img.to_rgba8(), PixelLayout::Rgba, w, h, quality)
    }
    _ => encode_webp_pixels(&img.to_rgb8(), PixelLayout::Rgb, w, h, quality),
  };

  encoded.map_err(|e| {
    Error::new(
      Status::InvalidArg,
      format!("Failed to process image: WebP encoding of {w}x{h} image failed: {e:?}"),
    )
  })
}

fn encode_webp_pixels(
  pixels: &[u8],
  layout: PixelLayout,
  width: u32,
  height: u32,
  quality: u8,
) -> Result<Vec<u8>, WebPEncodingError> {
  WebpEncoder::new(pixels, layout, width, height)
    .encode_simple(false, f32::from(quality))
    .map(|webp| webp.to_vec())
}

/// Statistics about the conversion process.
#[napi(object)]
pub struct ConversionStats {
  /// Number of files successfully converted
  pub converted: u32,
  /// Number of files skipped (already WebP or not an image)
  pub skipped: u32,
  /// Number of files that failed to convert
  pub errors: u32,
  /// List of error messages for failed conversions
  pub error_messages: Vec<String>,
}

/// Convert all images in a directory (and subdirectories) to WebP format.
///
/// This function recursively walks through the directory tree and converts
/// all supported image formats to lossy WebP (quality 80). Files that are already WebP are skipped.
/// Original files are preserved (not deleted).
///
/// **Input:** Directory path (String) - Path to the parent directory
///
/// **Returns:** Statistics about the conversion process
#[napi]
pub fn convert_images_to_webp_recursive(dir_path: String) -> napi::Result<ConversionStats> {
  let path = Path::new(&dir_path);

  if !path.exists() {
    return Err(Error::new(
      Status::InvalidArg,
      format!("Directory does not exist: {}", dir_path),
    ));
  }

  if !path.is_dir() {
    return Err(Error::new(
      Status::InvalidArg,
      format!("Path is not a directory: {}", dir_path),
    ));
  }

  let mut converted = 0u32;
  let mut skipped = 0u32;
  let mut errors = 0u32;
  let mut error_messages = Vec::new();

  // Walk through directory recursively
  for entry in WalkDir::new(path).into_iter().filter_map(|e| e.ok()) {
    let file_path = entry.path();

    // Skip if not a file
    if !file_path.is_file() {
      continue;
    }

    // Get file extension
    let extension = file_path
      .extension()
      .and_then(|ext| ext.to_str())
      .map(|s| s.to_lowercase());

    let Some(ext) = extension else {
      skipped += 1;
      continue;
    };

    // Skip if already WebP
    if ext == "webp" {
      skipped += 1;
      continue;
    }

    // Try to detect image format from extension
    // If format detection fails, try to open the file anyway
    let format_opt = ImageFormat::from_extension(&ext);
    let is_potential_image = format_opt.is_some()
      || matches!(
        ext.as_str(),
        "jpg" | "jpeg" | "png" | "gif" | "bmp" | "ico" | "tiff" | "tif"
      );

    if !is_potential_image {
      skipped += 1;
      continue;
    }

    // Check if WebP file already exists
    let webp_path = file_path.with_extension("webp");
    if webp_path.exists() {
      skipped += 1;
      continue;
    }

    // Try to convert the image (this will fail if it's not a valid image)
    match load_image_with_orientation_from_path(file_path) {
      Ok(img) => match encode_to_webp(&img, DEFAULT_QUALITY) {
        Ok(webp_data) => match fs::write(&webp_path, webp_data) {
          Ok(_) => {
            converted += 1;
          }
          Err(e) => {
            errors += 1;
            error_messages.push(format!(
              "Failed to write WebP file '{}': {}",
              webp_path.display(),
              e
            ));
          }
        },
        Err(e) => {
          errors += 1;
          error_messages.push(format!(
            "Failed to encode WebP for '{}': {}",
            file_path.display(),
            e
          ));
        }
      },
      Err(e) => {
        errors += 1;
        error_messages.push(format!(
          "Failed to open image '{}': {}",
          file_path.display(),
          e
        ));
      }
    }
  }

  // Return statistics
  Ok(ConversionStats {
    converted,
    skipped,
    errors,
    error_messages,
  })
}
