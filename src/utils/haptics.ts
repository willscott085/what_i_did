/** A short tap on phones that support it. iOS does not. */
export function vibrate() {
  if ("vibrate" in navigator) navigator.vibrate(10);
}
