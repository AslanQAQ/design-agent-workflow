// File-to-file geometry remains exact. The official read API returns integer
// positions and enclosing integer dimensions, so it can lose half a pixel.
export function matchesNativeBounds(exact,native){
 if(!native)return false;
 return ['x','y'].every(k=>Number.isInteger(native[k])&&Math.abs(native[k]-exact[k])<=.5)
  && ['width','height'].every(k=>Number.isFinite(exact[k])&&native[k]===Math.ceil(exact[k]));
}
