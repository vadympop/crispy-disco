export function avatarSrc(path: string | null | undefined): string | null {
  return path ? new URL(path, import.meta.env.API_URL).href : null;
}
