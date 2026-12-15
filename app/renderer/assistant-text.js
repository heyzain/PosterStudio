const friendlyErrors = [
  [/Could not read the OpenRouter response|ASSISTANT_UNREADABLE/i,
    'The assistant reply was empty or could not be read. Try again, or ask in a simpler way.'],
];

export function assistantError(error) {
  const message = String(error?.message ?? error ?? '').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  for (const [pattern, friendly] of friendlyErrors) if (pattern.test(message)) return friendly;
  return message || 'Something went wrong. Try again.';
}
