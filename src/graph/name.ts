// Graph files are shown without the .wg.json suffix.
export function graphName(path: string): string {
  return path.replace(/\.wg\.json$/i, '');
}
