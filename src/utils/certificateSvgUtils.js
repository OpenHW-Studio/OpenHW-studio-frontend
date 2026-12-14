import { generateQrDataUrl } from '../components/certification/qrCodeGenerator.js';
import { CERTIFICATE_LOGOS } from '../components/certification/logoDataUrls.js';

/**
 * Escape special XML characters so interpolated values never break SVG markup.
 */
function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Split a string into balanced lines up to maxChars per line (max 3 lines).
 */
function wrapTextLines(text, maxChars = 74, maxLines = 3) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  const consumedWords = lines.join(' ').split(/\s+/).filter(Boolean).length;
  const remaining = words.slice(consumedWords);
  if (remaining.length > 0) {
    const tail = remaining.join(' ');
    lines.push(tail.length > maxChars + 8 ? tail.slice(0, maxChars + 5) + '...' : tail);
  } else if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

/**
 * Prefix internal SVG defs IDs so multiple inline SVG previews never collide in the DOM.
 */
export function scopeSvgIds(svgMarkup, prefix) {
  if (!svgMarkup || !prefix) return svgMarkup || '';
  return String(svgMarkup)
    .replace(/\bid=(["'])([A-Za-z_][A-Za-z0-9_-]*)\1/g, (_, q, id) => `id=${q}${prefix}${id}${q}`)
    .replace(/url\(#([A-Za-z_][A-Za-z0-9_-]*)\)/g, (_, id) => `url(#${prefix}${id})`)
    .replace(/\b(xlink:)?href=(["'])#([A-Za-z_][A-Za-z0-9_-]*)\2/g, (_, xl = '', q, id) => `${xl}href=${q}#${prefix}${id}${q}`);
}

/**
 * Strip unsafe script tags / inline event handlers from user-provided SVG markup.
 */
function sanitizeSvgMarkup(svg) {
  return String(svg || '')
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

/**
 * Build the verification URL for a certificate serial/ID.
 */
export function buildVerificationUrl(certId = '2026-EXP-001') {
  const cleanId = encodeURIComponent(String(certId || '2026-EXP-001').trim());
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/verify/${cleanId}`;
  }
  return `https://openhw-studio.fossee.in/verify/${cleanId}`;
}

/**
 * Generate a crisp QR code data URL for a verification link.
 */
export function buildCertificateQrDataUrl(verificationUrl, size = 160) {
  try {
    return generateQrDataUrl(verificationUrl, {
      width: size,
      margin: 1,
      dark: '#000000',
      light: '#ffffff',
    });
  } catch (err) {
    console.error('QR code generation failed:', err);
    return '';
  }
}

/**
 * Inject a styled verification header banner at the top of any custom SVG that
 * does not already embed {{QR_CODE}}, placing the OpenHW-Studio logo on the left
 * and the scannable QR code + verification link on the right.
 */
export const DEFAULT_QR_HEADER_SVG = `<g>
  <rect x="0" y="0" width="900" height="104" fill="#f8fafc" />
  <rect x="0" y="0" width="900" height="5" fill="#2563eb" />
  <line x1="0" y1="104" x2="900" y2="104" stroke="#cbd5e1" stroke-width="1.5" />
  <image href="{{LOGO_OPENHW}}" x="28" y="20" width="128" height="64" preserveAspectRatio="xMidYMid meet" />
  <line x1="174" y1="22" x2="174" y2="82" stroke="#cbd5e1" stroke-width="1.5" />
  <text x="192" y="45" font-family="Inter, Arial, sans-serif" font-size="13" font-weight="800" fill="#0f172a" letter-spacing="0.8">VERIFIED HARDWARE CREDENTIAL</text>
  <text x="192" y="66" font-family="Inter, Arial, sans-serif" font-size="10.5" font-weight="600" fill="#64748b">Authenticated by OpenHW-Studio Public Ledger</text>
  <text x="774" y="38" text-anchor="end" font-family="Inter, Arial, sans-serif" font-size="10" font-weight="700" fill="#334155">Scan QR or open link to verify authenticity</text>
  <text x="774" y="56" text-anchor="end" font-family="Inter, Arial, sans-serif" font-size="10" font-weight="700" fill="#2563eb">{{VERIFY_URL}}</text>
  <text x="774" y="74" text-anchor="end" font-family="Inter, Arial, sans-serif" font-size="9" font-weight="500" fill="#64748b">Cryptographically signed • Requires no physical signature</text>
  <rect x="788" y="13" width="78" height="78" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5" />
  <image href="{{QR_CODE}}" x="793" y="18" width="68" height="68" preserveAspectRatio="xMidYMid meet" />
</g>`;

function prependGuaranteedQrHeader(svgMarkup, qrDataUrl, verificationUrl, customQrHeaderSvg = '') {
  if (!qrDataUrl || !/<svg\b/i.test(svgMarkup) || !/<\/svg>/i.test(svgMarkup)) {
    return svgMarkup;
  }

  let vbX = 0;
  let vbY = 0;
  let vbW = 900;
  let vbH = 600;

  const viewBoxMatch = svgMarkup.match(/<svg\b[^>]*\bviewBox\s*=\s*["']([^"']+)["']/i);
  if (viewBoxMatch) {
    const nums = viewBoxMatch[1].trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
      [vbX, vbY, vbW, vbH] = nums;
    }
  } else {
    const wMatch = svgMarkup.match(/<svg\b[^>]*\bwidth\s*=\s*["'](\d+(?:\.\d+)?)["']/i);
    const hMatch = svgMarkup.match(/<svg\b[^>]*\bheight\s*=\s*["'](\d+(?:\.\d+)?)["']/i);
    if (wMatch && Number(wMatch[1]) > 0) vbW = Number(wMatch[1]);
    if (hMatch && Number(hMatch[1]) > 0) vbH = Number(hMatch[1]);
  }

  const headerH = Math.max(98, Math.round(vbW * 0.115));
  const newVbH = vbH + headerH;

  const padX = Math.max(22, Math.round(vbW * 0.032));
  const accentBarH = Math.max(4, Math.round(headerH * 0.045));

  const logoH = Math.round(headerH * 0.62);
  const logoW = Math.round(logoH * 1.988);
  const logoX = vbX + padX;
  const logoY = vbY + Math.round((headerH - logoH) / 2) + 2;

  const divX = logoX + logoW + Math.round(vbW * 0.02);
  const labelX = divX + Math.round(vbW * 0.02);

  const qrSize = Math.max(58, Math.min(82, Math.round(headerH * 0.7)));
  const qrX = vbX + vbW - padX - qrSize;
  const qrY = vbY + Math.round((headerH - qrSize) / 2) + 2;
  const infoX = qrX - Math.round(vbW * 0.018);

  const titleFontSize = Math.max(10.5, Math.min(13.5, Number((vbW * 0.0135).toFixed(1))));
  const subFontSize = Math.max(8.5, Math.min(11, Number((vbW * 0.0108).toFixed(1))));
  const urlFontSize = Math.max(8.5, Math.min(10.8, Number((vbW * 0.0105).toFixed(1))));

  const safeUrl = escapeXml(verificationUrl);
  const safeQr = escapeXml(qrDataUrl);
  const safeLogo = CERTIFICATE_LOGOS.openHwStudio || CERTIFICATE_LOGOS.openHardware || '';

  const openTagMatch = svgMarkup.match(/<svg\b[^>]*>/i);
  const lastCloseIdx = svgMarkup.lastIndexOf('</svg>');
  if (!openTagMatch || lastCloseIdx === -1) return svgMarkup;

  let outerOpenTag = openTagMatch[0];
  if (viewBoxMatch) {
    outerOpenTag = outerOpenTag.replace(
      /\bviewBox\s*=\s*["'][^"']+["']/i,
      `viewBox="${vbX} ${vbY} ${vbW} ${newVbH}"`
    );
  } else {
    outerOpenTag = outerOpenTag.replace(
      /<svg\b/i,
      `<svg viewBox="${vbX} ${vbY} ${vbW} ${newVbH}"`
    );
  }
  outerOpenTag = outerOpenTag.replace(/\s+height\s*=\s*["']\d+(?:\.\d+)?(?:px)?["']/i, '');

  const innerBody = svgMarkup.slice(openTagMatch.index + openTagMatch[0].length, lastCloseIdx);

  const hasValidCustomQrHeader =
    typeof customQrHeaderSvg === 'string' &&
    customQrHeaderSvg.trim().length > 0 &&
    /\{\{QR_CODE\}\}/.test(customQrHeaderSvg);

  const customHeaderBlock = hasValidCustomQrHeader
    ? customQrHeaderSvg
        .replace(/\{\{QR_CODE\}\}/g, safeQr)
        .replace(/\{\{VERIFY_URL\}\}/g, safeUrl)
        .replace(/\{\{LOGO_OPENHW\}\}/g, safeLogo)
    : '';

  const headerGroup = customHeaderBlock || `
  <defs>
    <linearGradient id="openhw_hdr_bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#eff6ff" />
      <stop offset="48%" stop-color="#ffffff" />
      <stop offset="100%" stop-color="#ecfdf5" />
    </linearGradient>
    <linearGradient id="openhw_hdr_accent" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#1d4ed8" />
      <stop offset="50%" stop-color="#0284c7" />
      <stop offset="100%" stop-color="#10b981" />
    </linearGradient>
    <pattern id="openhw_hdr_dots" width="18" height="18" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="0.9" fill="#94a3b8" opacity="0.22" />
    </pattern>
  </defs>
  <g data-openhw-qr-header="true">
    <rect x="${vbX}" y="${vbY}" width="${vbW}" height="${headerH}" fill="url(#openhw_hdr_bg)" />
    <rect x="${vbX}" y="${vbY}" width="${vbW}" height="${headerH}" fill="url(#openhw_hdr_dots)" />
    <path d="M${vbX} ${vbY} L${vbX + Math.round(vbW * 0.28)} ${vbY} L${vbX + Math.round(vbW * 0.22)} ${vbY + headerH} L${vbX} ${vbY + headerH} Z" fill="#1d4ed8" opacity="0.04" />
    <path d="M${vbX + vbW} ${vbY} L${vbX + vbW - Math.round(vbW * 0.26)} ${vbY} L${vbX + vbW - Math.round(vbW * 0.2)} ${vbY + headerH} L${vbX + vbW} ${vbY + headerH} Z" fill="#10b981" opacity="0.05" />
    <rect x="${vbX}" y="${vbY}" width="${vbW}" height="${accentBarH}" fill="url(#openhw_hdr_accent)" />
    <line x1="${vbX}" y1="${vbY + headerH}" x2="${vbX + vbW}" y2="${vbY + headerH}" stroke="#cbd5e1" stroke-width="1.4" />

    <!-- Left: Authentic OpenHW-Studio Logo & Registry Label -->
    ${safeLogo ? `<image href="${safeLogo}" x="${logoX}" y="${logoY}" width="${logoW}" height="${logoH}" preserveAspectRatio="xMidYMid meet" />` : ''}
    <line x1="${divX}" y1="${vbY + Math.round(headerH * 0.24)}" x2="${divX}" y2="${vbY + Math.round(headerH * 0.78)}" stroke="#cbd5e1" stroke-width="1.3" />
    <text x="${labelX}" y="${vbY + Math.round(headerH * 0.45)}" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="${titleFontSize}" font-weight="800" fill="#0f172a" letter-spacing="1.2">VERIFIED HARDWARE CREDENTIAL</text>
    <text x="${labelX}" y="${vbY + Math.round(headerH * 0.69)}" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="${subFontSize}" font-weight="600" fill="#475569">Authenticated by OpenHW-Studio Public Ledger</text>

    <!-- Right: Verification Link & Scannable QR Code -->
    <text x="${infoX}" y="${vbY + Math.round(headerH * 0.40)}" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="${subFontSize}" font-weight="700" fill="#0f172a" text-anchor="end">Scan QR or open link to verify authenticity</text>
    <a href="${safeUrl}" target="_blank" rel="noopener noreferrer">
      <text x="${infoX}" y="${vbY + Math.round(headerH * 0.62)}" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="${urlFontSize}" font-weight="700" fill="#0284c7" text-anchor="end" text-decoration="underline">${safeUrl}</text>
    </a>
    <text x="${infoX}" y="${vbY + Math.round(headerH * 0.80)}" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="${Math.max(8, subFontSize - 1)}" font-weight="600" fill="#64748b" text-anchor="end">Cryptographically signed • Requires no physical signature</text>

    <rect x="${qrX - 4}" y="${qrY - 4}" width="${qrSize + 8}" height="${qrSize + 8}" rx="7" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.3" />
    <image href="${safeQr}" x="${qrX}" y="${qrY}" width="${qrSize}" height="${qrSize}" preserveAspectRatio="xMidYMid meet" />
  </g>`;

  return `${outerOpenTag}
  ${headerGroup}
  <svg x="${vbX}" y="${vbY + headerH}" width="${vbW}" height="${vbH}" viewBox="${vbX} ${vbY} ${vbW} ${vbH}">
    ${innerBody}
  </svg>
</svg>`;
}

/**
 * Validate custom certificate SVG markup.
 * When non-empty, custom SVGs must include valid <svg>...</svg> structure as well
 * as both {{STUDENT_NAME}} and {{SCHOOL_NAME}} placeholders before they can be used.
 */
export function validateCustomCertificateSvg(svgMarkup) {
  const trimmed = String(svgMarkup || '').trim();
  if (!trimmed) {
    return {
      isEmpty: true,
      hasSvgTags: false,
      hasStudentName: false,
      hasSchoolName: false,
      missingRequired: [],
      isValid: true,
      errorMessage: ''
    };
  }

  const hasSvgTags = /<svg\b/i.test(trimmed) && /<\/svg>/i.test(trimmed);
  const hasStudentName = /\{\{STUDENT_NAME\}\}/.test(trimmed);
  const hasSchoolName = /\{\{SCHOOL_NAME\}\}/.test(trimmed);
  const missingRequired = [];
  if (!hasStudentName) missingRequired.push('{{STUDENT_NAME}}');
  if (!hasSchoolName) missingRequired.push('{{SCHOOL_NAME}}');

  let errorMessage = '';
  if (!hasSvgTags) {
    errorMessage = 'Custom certificate SVG must include both <svg> and </svg> tags.';
  } else if (missingRequired.length > 0) {
    errorMessage = `Custom certificate cannot be used until both Student Name ({{STUDENT_NAME}}) and College / Institution ({{SCHOOL_NAME}}) are included in the SVG. Missing: ${missingRequired.join(', ')}`;
  }

  return {
    isEmpty: false,
    hasSvgTags,
    hasStudentName,
    hasSchoolName,
    missingRequired,
    isValid: hasSvgTags && missingRequired.length === 0,
    errorMessage
  };
}

/**
 * Render a custom certificate SVG template with dynamic student/school/credential
 * metadata and a guaranteed scannable QR code + verification URL at the top.
 */
export function renderCustomCertificateSvg(svgTemplate, options = {}) {
  if (!svgTemplate || typeof svgTemplate !== 'string') return '';

  const {
    studentName = 'OpenHW Studio Engineer',
    schoolName = '',
    certTitle = 'Certified Embedded Systems Specialist',
    issuerName = 'OpenHW Community Studio',
    description = 'Awarded for exceptional mastery and successful completion of all world missions.',
    accentColor = '#6366f1',
    date = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    serialNo = '2026-EXP-001',
    verificationUrl = buildVerificationUrl(serialNo),
  } = options;

  const qrDataUrl = buildCertificateQrDataUrl(verificationUrl, 160);
  const hasQrPlaceholder = /\{\{QR_CODE\}\}/.test(svgTemplate);
  const safeAccent = /^#[0-9a-fA-F]{3,8}$/.test(String(accentColor || '').trim())
    ? String(accentColor).trim()
    : '#6366f1';

  let rendered = sanitizeSvgMarkup(svgTemplate);

  // Support automatic multi-line wrapping on <text ... data-wrap="74">{{DESCRIPTION}}</text>
  rendered = rendered.replace(
    /<text([^>]*\bdata-wrap=["'](\d+)["'][^>]*)>\s*\{\{DESCRIPTION\}\}\s*<\/text>/gi,
    (_, attrs, maxCharsStr) => {
      const maxChars = Math.max(30, Number(maxCharsStr) || 74);
      const xMatch = attrs.match(/\bx=["']([^"']+)["']/i);
      const xAttr = xMatch ? xMatch[1] : '450';
      const lines = wrapTextLines(description, maxChars, 3);
      const tspans = lines
        .map((line, idx) => `<tspan x="${escapeXml(xAttr)}" dy="${idx === 0 ? 0 : 18}">${escapeXml(line)}</tspan>`)
        .join('');
      return `<text${attrs}>${tspans}</text>`;
    }
  );

  const customLogos = options?.logos || {};
  const resolveLogo = (key, fallback) => {
    if (Object.prototype.hasOwnProperty.call(customLogos, key)) {
      return customLogos[key] || '';
    }
    return fallback || '';
  };

  const logoTokenMap = {
    '{{LOGO_IITB}}': resolveLogo('iitb', CERTIFICATE_LOGOS.iitb),
    '{{LOGO_FOSSEE}}': resolveLogo('fossee', CERTIFICATE_LOGOS.fossee),
    '{{LOGO_OPENHW}}': resolveLogo('openHardware', CERTIFICATE_LOGOS.openHardware),
    '{{LOGO_NMEICT}}': resolveLogo('nmeict', CERTIFICATE_LOGOS.nmeict),
  };

  // If any standard logo is hidden, redistribute & center the remaining visible logos
  const hasHiddenLogo = Object.values(logoTokenMap).some((val) => !val);
  if (hasHiddenLogo) {
    const logoImgRegex = /<image\b[^>]*href=["'](\{\{LOGO_(?:IITB|FOSSEE|OPENHW|NMEICT)\}\})["'][^>]*\/?>/gi;
    const matches = [];
    let m;
    while ((m = logoImgRegex.exec(rendered)) !== null) {
      const tag = m[0];
      const token = m[1];
      const xMatch = tag.match(/\bx=["']([\d.]+)["']/i);
      const wMatch = tag.match(/\bwidth=["']([\d.]+)["']/i);
      if (xMatch && wMatch) {
        matches.push({
          tag,
          token,
          x: parseFloat(xMatch[1]),
          w: parseFloat(wMatch[1]),
        });
      }
    }

    if (matches.length > 1) {
      const minX = Math.min(...matches.map((item) => item.x));
      const maxX = Math.max(...matches.map((item) => item.x + item.w));
      const centerX = (minX + maxX) / 2;
      const visible = matches.filter((item) => Boolean(logoTokenMap[item.token]));

      if (visible.length > 0) {
        const totalW = visible.reduce((sum, item) => sum + item.w, 0);
        const gap = visible.length > 1
          ? Math.min(44, Math.max(16, (maxX - minX - totalW) / (visible.length + 1)))
          : 0;
        const groupW = totalW + gap * (visible.length - 1);
        let cursorX = centerX - groupW / 2;

        for (const item of matches) {
          if (!logoTokenMap[item.token]) {
            rendered = rendered.replace(item.tag, '');
          } else {
            const updatedTag = item.tag.replace(/\bx=["'][\d.]+["']/i, `x="${Math.round(cursorX)}"`);
            rendered = rendered.replace(item.tag, updatedTag);
            cursorX += item.w + gap;
          }
        }
      } else {
        for (const item of matches) {
          rendered = rendered.replace(item.tag, '');
        }
      }
    }
  }

  rendered = rendered
    .replace(/\{\{STUDENT_NAME\}\}/g, escapeXml(studentName))
    .replace(/\{\{SCHOOL_NAME\}\}/g, escapeXml(schoolName))
    .replace(/\{\{CERT_TITLE\}\}/g, escapeXml(certTitle))
    .replace(/\{\{ISSUER_NAME\}\}/g, escapeXml(issuerName))
    .replace(/\{\{DESCRIPTION\}\}/g, escapeXml(description))
    .replace(/\{\{ACCENT_COLOR\}\}/g, escapeXml(safeAccent))
    .replace(/\{\{DATE\}\}/g, escapeXml(date))
    .replace(/\{\{SERIAL_NO\}\}/g, escapeXml(serialNo))
    .replace(/\{\{VERIFY_URL\}\}/g, escapeXml(verificationUrl))
    .replace(/\{\{QR_CODE\}\}/g, qrDataUrl)
    .replace(/\{\{LOGO_IITB\}\}/g, resolveLogo('iitb', CERTIFICATE_LOGOS.iitb))
    .replace(/\{\{LOGO_FOSSEE\}\}/g, resolveLogo('fossee', CERTIFICATE_LOGOS.fossee))
    .replace(/\{\{LOGO_OPENHW\}\}/g, resolveLogo('openHardware', CERTIFICATE_LOGOS.openHardware))
    .replace(/\{\{LOGO_NMEICT\}\}/g, resolveLogo('nmeict', CERTIFICATE_LOGOS.nmeict))
    .replace(/\{\{LEAF_BG\}\}/g, CERTIFICATE_LOGOS.leaf || '');

  if (!hasQrPlaceholder) {
    rendered = prependGuaranteedQrHeader(rendered, qrDataUrl, verificationUrl, options?.customQrHeaderSvg);
  }

  return rendered;
}
