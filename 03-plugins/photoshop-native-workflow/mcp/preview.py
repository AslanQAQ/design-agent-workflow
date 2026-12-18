"""Finite native preview export; verify a staged image before publishing it."""
import hashlib
import io
import unicodedata
import json
import os
from pathlib import Path
import re
import tempfile

from PIL import Image, ImageCms

SCRIPT = Path(__file__).with_name('preview.jsx').read_text(encoding='utf-8')


def preview_options(args, output):
    jpeg = output.suffix.lower() in ('.jpg', '.jpeg')
    policy = args.get('color_policy', 'preserve')
    if policy not in ('preserve', 'srgb'):
        raise ValueError('color_policy must be preserve or srgb')
    convert = args.get('allow_8bit_conversion', False)
    if type(convert) is not bool:
        raise ValueError('allow_8bit_conversion must be boolean')
    quality = args.get('jpeg_quality', 10)
    if type(quality) is not int or not 0 <= quality <= 12:
        raise ValueError('jpeg_quality must be an integer from 0 to 12')
    background = args.get('jpeg_background')
    if jpeg and (not isinstance(background, str) or not re.fullmatch(r'#[0-9a-fA-F]{6}', background)):
        raise ValueError('JPEG requires an explicit jpeg_background such as #FFFFFF; use PNG for transparency')
    if not jpeg and any(k in args for k in ('jpeg_background', 'jpeg_quality', 'allow_8bit_conversion')):
        raise ValueError('PNG preserves its bit depth and transparency; JPEG-only options are not accepted')
    return {'format': 'JPEG' if jpeg else 'PNG', 'colorPolicy': policy,
            'allow8BitConversion': convert, 'jpegQuality': quality,
            'background': background.upper() if jpeg else None}


def checked_profile(data, expected, output_mode):
    if not data:
        if expected:
            raise ValueError('Output color profile was not embedded')
        return None
    if not expected:
        raise ValueError('Unexpected embedded color profile in an untagged export')
    try:
        profile = ImageCms.ImageCmsProfile(io.BytesIO(data))
        description = ImageCms.getProfileDescription(profile).strip(' \t\r\n\x00')
        space = profile.profile.xcolor_space.strip()
    except (OSError, TypeError, ValueError, ImageCms.PyCMSError) as exc:
        raise ValueError('Output color profile could not be decoded') from exc
    def normalized(value):
        return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())
    if normalized(description) != normalized(expected):
        raise ValueError(f'Output color profile mismatch: expected {expected!r}, embedded {description!r}')
    wanted_space = {'DocumentMode.RGB': 'RGB', 'DocumentMode.CMYK': 'CMYK',
                    'DocumentMode.GRAYSCALE': 'GRAY'}.get(output_mode)
    if wanted_space and space != wanted_space:
        raise ValueError(f'Output color profile space mismatch: expected {wanted_space}, embedded {space}')
    return description


def check_image(path, native, expected_format):
    with Image.open(path) as image:
        image.load()
        if image.format != expected_format:
            raise ValueError('Unexpected encoded image format')
        expected_size = (round(native['widthPx']), round(native['heightPx']))
        if image.size != expected_size:
            raise ValueError('Export dimensions differ from the source')
        if expected_format == 'JPEG' and image.mode not in ('RGB', 'CMYK', 'L'):
            raise ValueError('Unexpected JPEG color mode')
        if native['outputMode'] == 'DocumentMode.RGB' and image.mode not in ('RGB', 'RGBA'):
            raise ValueError('Encoded image did not retain the requested RGB mode')
        if native['outputMode'] == 'DocumentMode.CMYK' and image.mode != 'CMYK':
            raise ValueError('Encoded image did not retain CMYK mode')
        profile = image.info.get('icc_profile')
        result = {'format': image.format, 'widthPx': image.width, 'heightPx': image.height,
                  'mode': image.mode, 'iccProfilePresent': bool(profile)}
        result['iccProfileName'] = checked_profile(profile, native.get('profileName'), native['outputMode'])
    if expected_format == 'PNG':
        with path.open('rb') as stream:
            header = stream.read(26)
        if header[:8] != b'\x89PNG\r\n\x1a\n' or header[12:16] != b'IHDR':
            raise ValueError('Invalid PNG header')
        if header[24] != native['outputBits']:
            raise ValueError('PNG bit depth changed unexpectedly')
        result['bitsPerChannel'] = header[24]
        result['alphaChannel'] = header[25] in (4, 6)
    else:
        result['bitsPerChannel'] = 8
        result['alphaChannel'] = False
    result['sha256'] = hashlib.sha256(path.read_bytes()).hexdigest()
    result['bytes'] = path.stat().st_size
    return result


def export_preview(args, output, invoke, header):
    # This connector is Windows-only. Windows rename refuses an existing target,
    # including a file created after our initial existence check.
    if os.name != 'nt':
        raise RuntimeError('This Photoshop connector requires Windows')
    options = preview_options(args, output)
    if output.exists():
        raise FileExistsError('Output exists; choose a new version path')
    folder = Path(tempfile.mkdtemp(prefix='.ps-preview-', dir=str(output.parent)))
    staged = folder / ('preview.jpg' if options['format'] == 'JPEG' else 'preview.png')
    options['path'] = str(staged)
    options['temporaryName'] = 'PS preview ' + folder.name[12:]
    try:
        native = invoke(header, SCRIPT + '\nreturn encode(renderPreview(doc,' + json.dumps(options) + '));')
        if not native.get('ok') or not native.get('sourcePreserved') or not native.get('temporaryDocumentClosed'):
            raise RuntimeError('Native export did not confirm source preservation and temporary-copy closure')
        checked = check_image(staged, native, options['format'])
        # Same-volume rename publishes only a fully decoded image, without overwrite.
        os.rename(staged, output)
    except Exception as exc:
        # Preserve ambiguous output for diagnosis. Never repeat a native save here.
        raise RuntimeError(str(exc) + '; inspect the original operation before retrying. Staging: ' + str(folder)) from exc
    cleaned = False
    try:
        folder.rmdir()  # Only remove our now-empty staging directory.
        cleaned = True
    except OSError:
        pass
    return {**native, 'path': str(output), 'image': checked, 'stagingCleaned': cleaned,
            'stagingPath': None if cleaned else str(folder)}
