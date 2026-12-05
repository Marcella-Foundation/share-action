// An error whose message is written for the person reading the Actions log.
export class ShareError extends Error {
  constructor(message, {status, code} = {}) {
    super(message);
    this.name = 'ShareError';
    this.status = status;
    this.code = code;
  }
}

export const PERMISSIONS_LINE = 'permissions: { id-token: write, contents: read }';

export const MISSING_ID_TOKEN = [
  'This workflow is not allowed to ask GitHub for a sign-in token, so it can\'t publish.',
  `Add this line to .github/workflows/share.yml, at the top level (next to "on:"):`,
  '',
  `  ${PERMISSIONS_LINE}`,
  '',
  'It lets the workflow prove to Marcella Share which repo it comes from. No secrets are needed.',
].join('\n');
