/**
 * Event handler content attributes: the only `on…` attributes a browser runs as script.
 * Taken from Chromium 158 (every `on…` property of HTML elements, <body>, <frameset>,
 * <video>, <svg>, window and document), plus handlers that this list cannot show:
 * touch events (exposed only on touch devices) and SVG animation events.
 * An `on…` attribute that is not listed (`once`, `online-id`…) is plain data.
 */
export const EVENT_HANDLER_ATTRIBUTES: ReadonlySet<string> = new Set([
  // Chromium 158
  'onabort', 'onafterprint', 'onanimationcancel', 'onanimationend', 'onanimationiteration', 'onanimationstart',
  'onappinstalled', 'onauxclick', 'onbeforecopy', 'onbeforecut', 'onbeforeinput', 'onbeforeinstallprompt',
  'onbeforematch', 'onbeforepaste', 'onbeforeprint', 'onbeforetoggle', 'onbeforeunload', 'onbeforexrselect',
  'onblur', 'oncancel', 'oncanplay', 'oncanplaythrough', 'onchange', 'onclick', 'onclose', 'oncommand',
  'oncontentvisibilityautostatechange', 'oncontextlost', 'oncontextmenu', 'oncontextrestored', 'oncopy',
  'oncuechange', 'oncut', 'ondblclick', 'ondrag', 'ondragend', 'ondragenter', 'ondragleave', 'ondragover',
  'ondragstart', 'ondrop', 'ondurationchange', 'onemptied', 'onencrypted', 'onended', 'onenterpictureinpicture',
  'onerror', 'onfocus', 'onformdata', 'onfreeze', 'onfullscreenchange', 'onfullscreenerror',
  'ongamepadconnected', 'ongamepaddisconnected', 'ongotpointercapture', 'onhashchange', 'oninput',
  'oninstallresult', 'oninvalid', 'onkeydown', 'onkeypress', 'onkeyup', 'onlanguagechange',
  'onleavepictureinpicture', 'onload', 'onloadeddata', 'onloadedmetadata', 'onloadstart',
  'onlostpointercapture', 'onmessage', 'onmessageerror', 'onmousedown', 'onmouseenter', 'onmouseleave',
  'onmousemove', 'onmouseout', 'onmouseover', 'onmouseup', 'onmousewheel', 'onoffline', 'ononline',
  'onpagehide', 'onpagereveal', 'onpageshow', 'onpageswap', 'onpaste', 'onpause', 'onplay', 'onplaying',
  'onpointercancel', 'onpointerdown', 'onpointerenter', 'onpointerleave', 'onpointerlockchange',
  'onpointerlockerror', 'onpointermove', 'onpointerout', 'onpointerover', 'onpointerup', 'onpopstate',
  'onprerenderingchange', 'onprogress', 'onratechange', 'onreadystatechange', 'onrejectionhandled',
  'onreset', 'onresize', 'onresume', 'onscroll', 'onscrollend', 'onscrollsnapchange', 'onscrollsnapchanging',
  'onsearch', 'onsecuritypolicyviolation', 'onseeked', 'onseeking', 'onselect', 'onselectionchange',
  'onselectstart', 'onslotchange', 'onstalled', 'onstorage', 'onsubmit', 'onsuspend', 'ontimeupdate',
  'ontoggle', 'ontransitioncancel', 'ontransitionend', 'ontransitionrun', 'ontransitionstart',
  'onunhandledrejection', 'onunload', 'onvisibilitychange', 'onvolumechange', 'onwaiting', 'onwaitingforkey',
  'onwebkitanimationend', 'onwebkitanimationiteration', 'onwebkitanimationstart', 'onwebkitfullscreenchange',
  'onwebkitfullscreenerror', 'onwebkittransitionend', 'onwheel',
  // Touch events (only on touch-capable devices)
  'ontouchstart', 'ontouchend', 'ontouchmove', 'ontouchcancel',
  // SVG animation (SMIL) and legacy SVG events
  'onbegin', 'onend', 'onrepeat', 'onfocusin', 'onfocusout', 'onactivate', 'onzoom',
]);
