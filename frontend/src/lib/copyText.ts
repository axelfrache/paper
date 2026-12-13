/** Copies text to the clipboard. The Clipboard API needs HTTPS or localhost: false means it did not work. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
