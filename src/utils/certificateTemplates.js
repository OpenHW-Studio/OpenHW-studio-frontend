/**
 * 5 Curated Light, Print-Grade Diploma Certificate Templates for Adventure Maps.
 *
 * - Clean, authentic academic & institutional styling (no dark backgrounds, no UI wireframe icons)
 * - Prominent institutional logos ({{LOGO_IITB}}, {{LOGO_FOSSEE}}, {{LOGO_OPENHW}}, {{LOGO_NMEICT}}, {{LEAF_BG}})
 * - Standard computer-generated certificate disclaimer + clickable {{VERIFY_URL}} + scannable {{QR_CODE}}
 */

export const CERTIFICATE_TEMPLATES = [
  {
    id: 'classic-parchment',
    name: 'Classic Gold & Parchment',
    category: 'Academic Heritage',
    tagline: 'Warm parchment, foliage edge & gold frame',
    palette: ['#fffdf8', '#b48318', '#141824'],
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 660" width="100%" height="100%">
  <defs>
    <linearGradient id="tpl1_parchment" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fffdf8"/>
      <stop offset="55%" stop-color="#fcf7ea"/>
      <stop offset="100%" stop-color="#f6ebd4"/>
    </linearGradient>
    <linearGradient id="tpl1_gold" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="35%" stop-color="#d4af37"/>
      <stop offset="70%" stop-color="#b48318"/>
      <stop offset="100%" stop-color="#78510c"/>
    </linearGradient>
    <mask id="tpl1_leafMask">
      <linearGradient id="tpl1_leafFade" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="1"/>
        <stop offset="65%" stop-color="#ffffff" stop-opacity="0.55"/>
        <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
      </linearGradient>
      <rect x="0" y="0" width="185" height="660" fill="url(#tpl1_leafFade)"/>
    </mask>
  </defs>

  <!-- Parchment Base -->
  <rect width="900" height="660" rx="12" fill="url(#tpl1_parchment)"/>

  <!-- Authentic Watercolor Foliage Edge -->
  <image href="{{LEAF_BG}}" x="0" y="0" width="180" height="660" preserveAspectRatio="xMidYMid slice" mask="url(#tpl1_leafMask)" opacity="0.68"/>

  <!-- Ornate Outer & Inner Gold Borders -->
  <rect x="18" y="18" width="864" height="624" rx="8" fill="none" stroke="url(#tpl1_gold)" stroke-width="2.4"/>
  <rect x="27" y="27" width="846" height="606" rx="5" fill="none" stroke="#d4af37" stroke-width="1" stroke-opacity="0.75"/>
  <rect x="33" y="33" width="834" height="594" rx="4" fill="none" stroke="{{ACCENT_COLOR}}" stroke-width="0.9" stroke-opacity="0.28"/>

  <!-- Corner Framing Rules -->
  <g stroke="#b48318" stroke-width="2" fill="none">
    <path d="M27 65 L27 27 L65 27"/>
    <path d="M835 27 L873 27 L873 65"/>
    <path d="M27 595 L27 633 L65 633"/>
    <path d="M835 633 L873 633 L873 595"/>
  </g>

  <!-- Header -->
  <text x="450" y="76" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="12" font-weight="800" fill="#854d0e" text-anchor="middle" letter-spacing="4">{{ISSUER_NAME}}</text>
  <text x="450" y="124" font-family="'Georgia', 'Times New Roman', serif" font-size="34" font-weight="700" fill="#141824" text-anchor="middle" letter-spacing="2">CERTIFICATE OF EXCELLENCE</text>

  <line x1="230" y1="144" x2="670" y2="144" stroke="#d4af37" stroke-width="1.5"/>
  <line x1="340" y1="149" x2="560" y2="149" stroke="{{ACCENT_COLOR}}" stroke-width="1" stroke-opacity="0.6"/>

  <!-- Recipient -->
  <text x="450" y="188" font-family="'Georgia', 'Times New Roman', serif" font-size="15.5" font-style="italic" fill="#57534e" text-anchor="middle">This is to certify that</text>
  <text x="450" y="234" font-family="'Georgia', 'Times New Roman', serif" font-size="36" font-weight="700" font-style="italic" fill="#0f172a" text-anchor="middle">{{STUDENT_NAME}}</text>
  <line x1="255" y1="246" x2="645" y2="246" stroke="{{ACCENT_COLOR}}" stroke-width="2" stroke-opacity="0.7"/>
  <text x="450" y="270" font-family="'Georgia', 'Times New Roman', serif" font-size="15.5" font-style="italic" fill="#334155" text-anchor="middle">{{SCHOOL_NAME}}</text>

  <!-- Credential & Narrative -->
  <text x="450" y="304" font-family="'Georgia', 'Times New Roman', serif" font-size="14.5" font-style="italic" fill="#475569" text-anchor="middle">has successfully completed the curriculum and laboratory mastery for</text>
  <text x="450" y="336" font-family="'Georgia', 'Times New Roman', serif" font-size="20.5" font-weight="700" fill="{{ACCENT_COLOR}}" text-anchor="middle">{{CERT_TITLE}}</text>
  <text x="450" y="366" font-family="'Georgia', 'Times New Roman', serif" font-size="13.5" font-style="italic" fill="#475569" text-anchor="middle" data-wrap="76">{{DESCRIPTION}}</text>

  <!-- Credential Metadata Row -->
  <text x="58" y="424" font-family="'Georgia', 'Times New Roman', serif" font-size="12.5" font-weight="700" fill="#1e293b">Issued by {{ISSUER_NAME}}</text>
  <text x="842" y="424" font-family="'Inter', -apple-system, sans-serif" font-size="11.5" font-weight="700" fill="#78716c" text-anchor="end">Issued: {{DATE}}  •  Credential ID: {{SERIAL_NO}}</text>
  <line x1="58" y1="436" x2="842" y2="436" stroke="#d4af37" stroke-width="1" stroke-opacity="0.65"/>

  <!-- QR + Prominent Institutional Logos Row -->
  <rect x="58" y="454" width="78" height="78" rx="6" fill="#ffffff" stroke="#d4af37" stroke-width="1.3"/>
  <image href="{{QR_CODE}}" x="62" y="458" width="70" height="70" preserveAspectRatio="xMidYMid meet"/>

  <g transform="translate(164, 458)">
    <image href="{{LOGO_IITB}}" x="0" y="0" width="84" height="66" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_FOSSEE}}" x="118" y="4" width="152" height="58" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_OPENHW}}" x="304" y="4" width="156" height="58" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_NMEICT}}" x="494" y="6" width="184" height="54" preserveAspectRatio="xMidYMid meet"/>
  </g>

  <!-- Official Computer-Generated Verification Disclaimer -->
  <g transform="translate(450, 574)">
    <text x="0" y="0" text-anchor="middle" fill="#1e3a8a" font-size="10.5" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">
      <tspan font-weight="bold">* This is a computer generated certificate and requires no signature.</tspan>
      <tspan fill="#334155"> To verify authenticity, scan the QR code or visit:</tspan>
    </text>
    <a href="{{VERIFY_URL}}" target="_blank" rel="noopener noreferrer">
      <text x="0" y="18" text-anchor="middle" fill="#0284c7" font-size="10.5" font-weight="bold" text-decoration="underline" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">{{VERIFY_URL}}</text>
    </a>
  </g>
</svg>`
  },
  {
    id: 'royal-emerald-diploma',
    name: 'Emerald & Brass Diploma',
    category: 'University Honors',
    tagline: 'Forest green band, cream body & brass trim',
    palette: ['#fcfaf2', '#1b4332', '#c59b27'],
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 660" width="100%" height="100%">
  <defs>
    <linearGradient id="tpl2_emerald" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#1b4332"/>
      <stop offset="50%" stop-color="#064e3b"/>
      <stop offset="100%" stop-color="#1b4332"/>
    </linearGradient>
    <linearGradient id="tpl2_brass" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#b48318"/>
      <stop offset="50%" stop-color="#eab308"/>
      <stop offset="100%" stop-color="#b48318"/>
    </linearGradient>
  </defs>

  <!-- Cream Diploma Base -->
  <rect width="900" height="660" rx="12" fill="#fcfaf2"/>

  <!-- Top Emerald Header Band -->
  <path d="M12 0 L888 0 Q900 0 900 12 L900 82 L0 82 L0 12 Q0 0 12 0 Z" fill="url(#tpl2_emerald)"/>
  <rect x="0" y="82" width="900" height="4" fill="url(#tpl2_brass)"/>

  <!-- Banner Text -->
  <text x="48" y="48" font-family="'Inter', -apple-system, sans-serif" font-size="12" font-weight="800" fill="#fef3c7" letter-spacing="3">{{ISSUER_NAME}}</text>
  <text x="852" y="48" font-family="'Courier New', monospace" font-size="12" font-weight="700" fill="#fde68a" text-anchor="end">{{SERIAL_NO}}</text>

  <!-- Double Diploma Frame -->
  <rect x="20" y="104" width="860" height="536" rx="8" fill="none" stroke="#c59b27" stroke-width="1.5"/>
  <rect x="26" y="110" width="848" height="524" rx="5" fill="none" stroke="#1b4332" stroke-width="0.8" stroke-opacity="0.35"/>

  <!-- Body Typography -->
  <text x="450" y="158" font-family="'Georgia', 'Times New Roman', serif" font-size="32" font-weight="700" fill="#1b4332" text-anchor="middle" letter-spacing="2.2">CERTIFICATE OF HONOR</text>
  <text x="450" y="190" font-family="'Georgia', 'Times New Roman', serif" font-size="15" font-style="italic" fill="#4b5563" text-anchor="middle">This academic &amp; laboratory distinction is conferred upon</text>

  <text x="450" y="238" font-family="'Georgia', 'Times New Roman', serif" font-size="36" font-weight="700" font-style="italic" fill="#0f172a" text-anchor="middle">{{STUDENT_NAME}}</text>
  <text x="450" y="268" font-family="'Georgia', 'Times New Roman', serif" font-size="15.5" font-style="italic" fill="#374151" text-anchor="middle">{{SCHOOL_NAME}}</text>

  <line x1="260" y1="288" x2="640" y2="288" stroke="#c59b27" stroke-width="1.3"/>

  <text x="450" y="322" font-family="'Georgia', 'Times New Roman', serif" font-size="20.5" font-weight="700" fill="{{ACCENT_COLOR}}" text-anchor="middle">{{CERT_TITLE}}</text>
  <text x="450" y="352" font-family="'Georgia', 'Times New Roman', serif" font-size="13.5" font-style="italic" fill="#4b5563" text-anchor="middle" data-wrap="76">{{DESCRIPTION}}</text>

  <!-- Credential Metadata Row -->
  <text x="58" y="422" font-family="'Georgia', serif" font-size="12.5" font-weight="700" fill="#064e3b">Issued by {{ISSUER_NAME}}</text>
  <text x="842" y="422" font-family="'Inter', -apple-system, sans-serif" font-size="11.5" font-weight="700" fill="#4b5563" text-anchor="end">Conferred: {{DATE}}  •  ID: {{SERIAL_NO}}</text>
  <line x1="58" y1="434" x2="842" y2="434" stroke="#c59b27" stroke-width="1" stroke-opacity="0.7"/>

  <!-- QR + Prominent Institutional Logos Row -->
  <rect x="58" y="452" width="78" height="78" rx="6" fill="#ffffff" stroke="#c59b27" stroke-width="1.3"/>
  <image href="{{QR_CODE}}" x="62" y="456" width="70" height="70" preserveAspectRatio="xMidYMid meet"/>

  <g transform="translate(164, 456)">
    <image href="{{LOGO_IITB}}" x="0" y="0" width="84" height="66" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_FOSSEE}}" x="118" y="4" width="152" height="58" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_OPENHW}}" x="304" y="4" width="156" height="58" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_NMEICT}}" x="494" y="6" width="184" height="54" preserveAspectRatio="xMidYMid meet"/>
  </g>

  <!-- Official Computer-Generated Verification Disclaimer -->
  <g transform="translate(450, 574)">
    <text x="0" y="0" text-anchor="middle" fill="#1e3a8a" font-size="10.5" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">
      <tspan font-weight="bold">* This is a computer generated certificate and requires no signature.</tspan>
      <tspan fill="#334155"> To verify authenticity, scan the QR code or visit:</tspan>
    </text>
    <a href="{{VERIFY_URL}}" target="_blank" rel="noopener noreferrer">
      <text x="0" y="18" text-anchor="middle" fill="#0284c7" font-size="10.5" font-weight="bold" text-decoration="underline" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">{{VERIFY_URL}}</text>
    </a>
  </g>
</svg>`
  },
  {
    id: 'oxford-navy',
    name: 'Oxford Navy & White',
    category: 'Classic Diploma',
    tagline: 'Crisp white sheet, navy double rule & gold accent',
    palette: ['#ffffff', '#1e3a8a', '#d4af37'],
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 660" width="100%" height="100%">
  <defs>
    <linearGradient id="tpl3_bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#f8fafc"/>
    </linearGradient>
  </defs>

  <!-- Crisp White Sheet -->
  <rect width="900" height="660" rx="12" fill="url(#tpl3_bg)"/>

  <!-- Classic Navy & Gold Borders -->
  <rect x="20" y="20" width="860" height="620" rx="6" fill="none" stroke="#1e3a8a" stroke-width="3"/>
  <rect x="28" y="28" width="844" height="604" rx="4" fill="none" stroke="#d4af37" stroke-width="1.2"/>

  <!-- Subtle Corner Accents -->
  <g stroke="#1e3a8a" stroke-width="3" fill="none">
    <path d="M36 66 L36 36 L66 36"/>
    <path d="M834 36 L864 36 L864 66"/>
    <path d="M36 594 L36 624 L66 624"/>
    <path d="M834 624 L864 624 L864 594"/>
  </g>

  <!-- Top Eyebrow & Title -->
  <text x="450" y="76" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="12" font-weight="800" fill="#1e3a8a" text-anchor="middle" letter-spacing="3.8">{{ISSUER_NAME}}</text>
  <text x="450" y="122" font-family="'Georgia', 'Times New Roman', serif" font-size="33" font-weight="700" fill="#0f172a" text-anchor="middle" letter-spacing="1.6">CERTIFICATE OF ACHIEVEMENT</text>
  <rect x="330" y="138" width="240" height="3" rx="1.5" fill="{{ACCENT_COLOR}}"/>

  <!-- Recipient -->
  <text x="450" y="184" font-family="'Inter', -apple-system, sans-serif" font-size="14" fill="#64748b" text-anchor="middle">This certificate is proudly presented to</text>
  <text x="450" y="232" font-family="'Georgia', 'Times New Roman', serif" font-size="36" font-weight="700" font-style="italic" fill="#1e3a8a" text-anchor="middle">{{STUDENT_NAME}}</text>
  <text x="450" y="262" font-family="'Inter', -apple-system, sans-serif" font-size="14" font-weight="600" fill="#334155" text-anchor="middle">{{SCHOOL_NAME}}</text>

  <line x1="220" y1="284" x2="680" y2="284" stroke="#cbd5e1" stroke-width="1.2"/>

  <!-- Credential Title & Description -->
  <text x="450" y="316" font-family="'Inter', -apple-system, sans-serif" font-size="13.5" fill="#64748b" text-anchor="middle">for demonstrating technical proficiency in</text>
  <text x="450" y="348" font-family="'Georgia', 'Times New Roman', serif" font-size="20.5" font-weight="700" fill="{{ACCENT_COLOR}}" text-anchor="middle">{{CERT_TITLE}}</text>
  <text x="450" y="376" font-family="'Inter', -apple-system, sans-serif" font-size="13" fill="#475569" text-anchor="middle" data-wrap="76">{{DESCRIPTION}}</text>

  <!-- Credential Metadata Row -->
  <text x="58" y="424" font-family="'Inter', -apple-system, sans-serif" font-size="12" font-weight="700" fill="#0f172a">Issued by {{ISSUER_NAME}}</text>
  <text x="842" y="424" font-family="'Inter', -apple-system, sans-serif" font-size="11.5" font-weight="700" fill="#475569" text-anchor="end">Issued: {{DATE}}  •  ID: {{SERIAL_NO}}</text>
  <line x1="58" y1="436" x2="842" y2="436" stroke="#cbd5e1" stroke-width="1"/>

  <!-- QR + Prominent Institutional Logos Row -->
  <rect x="58" y="454" width="78" height="78" rx="6" fill="#ffffff" stroke="#1e3a8a" stroke-width="1.2"/>
  <image href="{{QR_CODE}}" x="62" y="458" width="70" height="70" preserveAspectRatio="xMidYMid meet"/>

  <g transform="translate(164, 458)">
    <image href="{{LOGO_IITB}}" x="0" y="0" width="84" height="66" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_FOSSEE}}" x="118" y="4" width="152" height="58" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_OPENHW}}" x="304" y="4" width="156" height="58" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_NMEICT}}" x="494" y="6" width="184" height="54" preserveAspectRatio="xMidYMid meet"/>
  </g>

  <!-- Official Computer-Generated Verification Disclaimer -->
  <g transform="translate(450, 574)">
    <text x="0" y="0" text-anchor="middle" fill="#1e3a8a" font-size="10.5" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">
      <tspan font-weight="bold">* This is a computer generated certificate and requires no signature.</tspan>
      <tspan fill="#334155"> To verify authenticity, scan the QR code or visit:</tspan>
    </text>
    <a href="{{VERIFY_URL}}" target="_blank" rel="noopener noreferrer">
      <text x="0" y="18" text-anchor="middle" fill="#0284c7" font-size="10.5" font-weight="bold" text-decoration="underline" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">{{VERIFY_URL}}</text>
    </a>
  </g>
</svg>`
  },
  {
    id: 'minimal-swiss',
    name: 'Modern Studio White',
    category: 'Minimalist Editorial',
    tagline: 'Clean white layout, accent bar & large logos',
    palette: ['#ffffff', '#6366f1', '#0f172a'],
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 660" width="100%" height="100%">
  <!-- Pure White Canvas -->
  <rect width="900" height="660" rx="12" fill="#ffffff"/>
  <rect x="1" y="1" width="898" height="658" rx="12" fill="none" stroke="#e2e8f0" stroke-width="1.5"/>

  <!-- Left Vertical Accent Strip -->
  <path d="M12 0 L24 0 L24 660 L12 660 Q0 660 0 648 L0 12 Q0 0 12 0 Z" fill="{{ACCENT_COLOR}}"/>

  <!-- Top Header Bar -->
  <text x="60" y="64" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="12" font-weight="800" fill="#64748b" letter-spacing="3">{{ISSUER_NAME}}</text>
  <text x="844" y="64" font-family="'Courier New', monospace" font-size="12" font-weight="700" fill="#475569" text-anchor="end">{{SERIAL_NO}}</text>
  <line x1="60" y1="82" x2="844" y2="82" stroke="#e2e8f0" stroke-width="1.2"/>

  <!-- Editorial Headline -->
  <text x="60" y="140" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="50" font-weight="900" fill="#0f172a" letter-spacing="-1.4">Certificate</text>
  <text x="60" y="170" font-family="'Inter', -apple-system, BlinkMacSystemFont, sans-serif" font-size="13" font-weight="800" fill="{{ACCENT_COLOR}}" letter-spacing="2.4">OF LABORATORY MASTERY</text>

  <!-- Recipient -->
  <text x="60" y="216" font-family="'Inter', -apple-system, sans-serif" font-size="13.5" font-weight="600" fill="#64748b">Presented to</text>
  <text x="60" y="262" font-family="'Georgia', 'Times New Roman', serif" font-size="37" font-weight="700" font-style="italic" fill="#0f172a">{{STUDENT_NAME}}</text>
  <text x="60" y="290" font-family="'Inter', -apple-system, sans-serif" font-size="14.5" font-weight="600" fill="#475569">{{SCHOOL_NAME}}</text>

  <line x1="60" y1="312" x2="844" y2="312" stroke="#e2e8f0" stroke-width="1.2"/>

  <!-- Track & Description -->
  <text x="60" y="346" font-family="'Inter', -apple-system, sans-serif" font-size="20.5" font-weight="800" fill="{{ACCENT_COLOR}}">{{CERT_TITLE}}</text>
  <text x="60" y="376" font-family="'Inter', -apple-system, sans-serif" font-size="13.5" fill="#475569" data-wrap="78">{{DESCRIPTION}}</text>

  <!-- Metadata Row -->
  <text x="60" y="424" font-family="'Inter', -apple-system, sans-serif" font-size="12" font-weight="700" fill="#0f172a">Issued by {{ISSUER_NAME}}</text>
  <text x="844" y="424" font-family="'Inter', -apple-system, sans-serif" font-size="11.5" font-weight="700" fill="#64748b" text-anchor="end">Issued: {{DATE}}  •  ID: {{SERIAL_NO}}</text>
  <line x1="60" y1="436" x2="844" y2="436" stroke="#e2e8f0" stroke-width="1.2"/>

  <!-- Prominent Institutional Logos + Right QR Code -->
  <g transform="translate(60, 456)">
    <image href="{{LOGO_IITB}}" x="0" y="0" width="82" height="64" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_FOSSEE}}" x="116" y="4" width="150" height="56" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_OPENHW}}" x="300" y="4" width="154" height="56" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_NMEICT}}" x="488" y="6" width="180" height="52" preserveAspectRatio="xMidYMid meet"/>
  </g>

  <rect x="766" y="452" width="78" height="78" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.2"/>
  <image href="{{QR_CODE}}" x="770" y="456" width="70" height="70" preserveAspectRatio="xMidYMid meet"/>

  <!-- Official Computer-Generated Verification Disclaimer -->
  <g transform="translate(452, 574)">
    <text x="0" y="0" text-anchor="middle" fill="#1e3a8a" font-size="10.5" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">
      <tspan font-weight="bold">* This is a computer generated certificate and requires no signature.</tspan>
      <tspan fill="#334155"> To verify authenticity, scan the QR code or visit:</tspan>
    </text>
    <a href="{{VERIFY_URL}}" target="_blank" rel="noopener noreferrer">
      <text x="0" y="18" text-anchor="middle" fill="#0284c7" font-size="10.5" font-weight="bold" text-decoration="underline" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">{{VERIFY_URL}}</text>
    </a>
  </g>
</svg>`
  },
  {
    id: 'crimson-heritage',
    name: 'Heritage Ivory & Crimson',
    category: 'Distinguished Merit',
    tagline: 'Alabaster paper, crimson border & classic serif',
    palette: ['#fffcf9', '#7f1d1d', '#b48318'],
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 660" width="100%" height="100%">
  <!-- Warm Alabaster Canvas -->
  <rect width="900" height="660" rx="12" fill="#fffcf9"/>

  <!-- Crimson & Gold Frame -->
  <rect x="18" y="18" width="864" height="624" rx="8" fill="none" stroke="#7f1d1d" stroke-width="2.6"/>
  <rect x="26" y="26" width="848" height="608" rx="5" fill="none" stroke="#b48318" stroke-width="1.2"/>

  <!-- Top Crimson Accent Ribbon Bar -->
  <rect x="26" y="26" width="848" height="10" fill="#7f1d1d"/>

  <!-- Header -->
  <text x="450" y="80" font-family="'Inter', -apple-system, sans-serif" font-size="12" font-weight="800" fill="#7f1d1d" text-anchor="middle" letter-spacing="3.8">{{ISSUER_NAME}}</text>
  <text x="450" y="128" font-family="'Georgia', 'Times New Roman', serif" font-size="34" font-weight="700" fill="#1c1917" text-anchor="middle" letter-spacing="2">CERTIFICATE OF MERIT</text>

  <line x1="250" y1="146" x2="650" y2="146" stroke="#b48318" stroke-width="1.5"/>

  <!-- Recipient -->
  <text x="450" y="188" font-family="'Georgia', 'Times New Roman', serif" font-size="15" font-style="italic" fill="#57534e" text-anchor="middle">This distinction is awarded with honors to</text>
  <text x="450" y="236" font-family="'Georgia', 'Times New Roman', serif" font-size="36" font-weight="700" font-style="italic" fill="#7f1d1d" text-anchor="middle">{{STUDENT_NAME}}</text>
  <text x="450" y="266" font-family="'Georgia', 'Times New Roman', serif" font-size="15.5" font-style="italic" fill="#44403c" text-anchor="middle">{{SCHOOL_NAME}}</text>

  <line x1="280" y1="286" x2="620" y2="286" stroke="#d6d3d1" stroke-width="1.2"/>

  <!-- Track & Narrative -->
  <text x="450" y="318" font-family="'Georgia', 'Times New Roman', serif" font-size="14" font-style="italic" fill="#57534e" text-anchor="middle">in recognition of completing all practical engineering challenges in</text>
  <text x="450" y="350" font-family="'Georgia', 'Times New Roman', serif" font-size="20.5" font-weight="700" fill="{{ACCENT_COLOR}}" text-anchor="middle">{{CERT_TITLE}}</text>
  <text x="450" y="378" font-family="'Georgia', 'Times New Roman', serif" font-size="13.5" font-style="italic" fill="#57534e" text-anchor="middle" data-wrap="76">{{DESCRIPTION}}</text>

  <!-- Credential Metadata Row -->
  <text x="58" y="426" font-family="'Georgia', serif" font-size="12.5" font-weight="700" fill="#7f1d1d">Issued by {{ISSUER_NAME}}</text>
  <text x="842" y="426" font-family="'Inter', -apple-system, sans-serif" font-size="11.5" font-weight="700" fill="#57534e" text-anchor="end">Issued: {{DATE}}  •  ID: {{SERIAL_NO}}</text>
  <line x1="58" y1="438" x2="842" y2="438" stroke="#b48318" stroke-width="1" stroke-opacity="0.7"/>

  <!-- QR + Prominent Institutional Logos Row -->
  <rect x="58" y="456" width="78" height="78" rx="6" fill="#ffffff" stroke="#b48318" stroke-width="1.3"/>
  <image href="{{QR_CODE}}" x="62" y="460" width="70" height="70" preserveAspectRatio="xMidYMid meet"/>

  <g transform="translate(164, 460)">
    <image href="{{LOGO_IITB}}" x="0" y="0" width="84" height="66" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_FOSSEE}}" x="118" y="4" width="152" height="58" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_OPENHW}}" x="304" y="4" width="156" height="58" preserveAspectRatio="xMidYMid meet"/>
    <image href="{{LOGO_NMEICT}}" x="494" y="6" width="184" height="54" preserveAspectRatio="xMidYMid meet"/>
  </g>

  <!-- Official Computer-Generated Verification Disclaimer -->
  <g transform="translate(450, 574)">
    <text x="0" y="0" text-anchor="middle" fill="#1e3a8a" font-size="10.5" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">
      <tspan font-weight="bold">* This is a computer generated certificate and requires no signature.</tspan>
      <tspan fill="#334155"> To verify authenticity, scan the QR code or visit:</tspan>
    </text>
    <a href="{{VERIFY_URL}}" target="_blank" rel="noopener noreferrer">
      <text x="0" y="18" text-anchor="middle" fill="#0284c7" font-size="10.5" font-weight="bold" text-decoration="underline" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif">{{VERIFY_URL}}</text>
    </a>
  </g>
</svg>`
  }
];

export function findCertificateTemplateBySvg(svg) {
  if (!svg || typeof svg !== 'string') return null;
  const normalized = svg.trim();
  return CERTIFICATE_TEMPLATES.find(t => t.svg.trim() === normalized) || null;
}
