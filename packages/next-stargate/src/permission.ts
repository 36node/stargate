/**
 * Permission strings are colon-separated segments, for example `order:read`.
 *
 * A granted permission is a pattern:
 * - `*` as a whole segment matches the rest of the string, including further segments.
 * - `*` inside a segment (`a:b*:c`) matches within that segment.
 * - `(b|c)` matches either alternative.
 * - `!c` or `!(c|d)` matches any single segment except the listed ones.
 *
 * Patterns are compiled to regular expressions without escaping, so keep
 * segments to letters, digits, `-` and `_`.
 */
function exclusion(segment: string): string {
  const names = segment.startsWith("!(")
    ? segment.slice(2, -1).split("|")
    : [segment.slice(1)];
  return `(?!${names.join("$|")}$)[^:]*`;
}

function segmentPattern(segment: string): string {
  if (segment.startsWith("!")) {
    return exclusion(segment);
  }
  return segment === "*" ? ".*" : segment.replaceAll("*", "[^:]*");
}

function compile(granted: string): RegExp {
  return new RegExp(`^${granted.split(":").map(segmentPattern).join(":")}$`);
}

/**
 * Returns true when every required permission is matched by at least one
 * granted permission. No required permission means true.
 *
 * The list of granted permissions comes from the application, not from the
 * Stargate session. Has no React or server-only dependency, so it runs in
 * Server Components, Route Handlers, Server Actions and the browser.
 */
export function checkPermission(
  userPermissions: string[],
  ...required: string[]
): boolean {
  if (required.length === 0) {
    return true;
  }
  return required.every((permission) =>
    userPermissions.some((granted) => compile(granted).test(permission))
  );
}
