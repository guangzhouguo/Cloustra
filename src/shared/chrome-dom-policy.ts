/** The phone executes only our renderer. Passive custom HTML keeps its layout
 * and children; active embeddings require a separate, explicit implementation. */
const svgTags='svg g defs symbol use path rect circle ellipse line polyline polygon text tspan textPath linearGradient radialGradient stop clipPath mask pattern marker title desc switch filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence'.split(' '),svgAttributes='id class role aria-label aria-hidden viewBox preserveAspectRatio width height x y x1 x2 y1 y2 cx cy r rx ry d points fill fill-rule fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset stroke-opacity opacity transform clip-path clip-rule mask filter offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod patternUnits patternContentUnits patternTransform marker-start marker-mid marker-end markerWidth markerHeight refX refY orient font-family font-size font-weight text-anchor dominant-baseline dx dy rotate lengthAdjust textLength startOffset'.split(' ');
export function chromeSvgTagName(name:string){return svgTags.find(tag=>tag.toLowerCase()===name.toLowerCase());}
export function chromeSvgAttributeName(name:string){return ['href','xlink:href',...svgAttributes].find(attribute=>attribute.toLowerCase()===name.toLowerCase());}
export function safeChromeElement(tag:string,namespace?:'svg'|'shadow'):boolean {
 if(namespace==='shadow')return tag==='#shadow-root';
 if(namespace==='svg')return svgTags.includes(tag);
 return /^[a-z][a-z0-9-]{0,63}$/.test(tag)&&!'script style link meta base noscript template iframe object embed applet canvas portal fencedframe'.split(' ').includes(tag);
}
export function safeChromeSvgAttribute(name:string,value:string):boolean {
 if(name==='href'||name==='xlink:href')return /^#[a-zA-Z_][\w:.-]{0,255}$/.test(value);
 if(!svgAttributes.includes(name))return false;
 // SVG paint servers may only reference a local ID, never a network/script URL.
 return value.length<=64000&&!/[<>\u0000-\u001f]/.test(value)&&(!/url\s*\(/i.test(value)||/^url\(\s*#[\w:.-]+\s*\)$/.test(value));
}
