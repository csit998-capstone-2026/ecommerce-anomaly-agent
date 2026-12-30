// Only an explicit call loads the local cl100k_base encoder. No provider requests.
let cached: Promise<(text: string) => number> | undefined;
export function localTokenizer() {
  cached ??= import('js-tiktoken').then(({getEncoding}) => {
    const encoding = getEncoding('cl100k_base');
    return (text: string) => encoding.encode(text,[],[]).length;
  });
  return cached;
}
