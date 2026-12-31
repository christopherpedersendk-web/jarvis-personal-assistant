import { isAbsolute, join } from 'node:path';

// Test servers get explicit disposable paths and a small OS-runtime whitelist.
// Do not inherit credentials, Node preload hooks, home configuration, proxies,
// Git helpers or live integration flags from the test runner's environment.
const RUNTIME_ENV = ['PATH', 'SystemRoot', 'WINDIR', 'TMPDIR', 'TEMP', 'TMP'];
export function syntheticServerEnv({ dataDir, accessToken, port, timeZone = 'Europe/Copenhagen',
  browserResearch = false, professionalReplay = false, localOnly = false, strictMail = false, modelKey = 'REPLACE_WITH_YOUR_OWN_KEY', kioskLanPort = null, githubHubPort = null, ollamaPort = null }, inherited = process.env) {
  if (typeof dataDir !== 'string' || !isAbsolute(dataDir)) throw new Error('Synthetic dataDir must be an absolute temporary path.');
  if (typeof accessToken !== 'string' || accessToken.length < 24) throw new Error('A synthetic access token is required.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('An explicit local test port is required.');
  if (kioskLanPort !== null && (!Number.isInteger(kioskLanPort) || kioskLanPort < 1024 || kioskLanPort > 65535))
    throw new Error('Synthetic kioskLanPort must be an integer between 1024 and 65535.');
  if (githubHubPort !== null && (!Number.isInteger(githubHubPort) || githubHubPort < 1024 || githubHubPort > 65535))
    throw new Error('Synthetic githubHubPort must be an integer between 1024 and 65535.');
  if (ollamaPort !== null && (!Number.isInteger(ollamaPort) || ollamaPort < 1024 || ollamaPort > 65535))
    throw new Error('Synthetic ollamaPort must be an integer between 1024 and 65535.');
  if (modelKey !== 'REPLACE_WITH_YOUR_OWN_KEY' && !/^sk-synthetic-[A-Za-z0-9-]+$/.test(modelKey))
    throw new Error('Only a clearly synthetic model key is allowed in this fixture.');
  return {
    ...Object.fromEntries(RUNTIME_ENV.filter(name => typeof inherited[name] === 'string' && inherited[name])
      .map(name => [name, inherited[name]])),
    ...(strictMail === true ? { ASTINUS_EMAIL_PRIVACY_MODE: 'local_only' } : {}),
    ...(localOnly === true ? { ASTINUS_PRIVACY_MODE: 'local_only' } : {}),
    JARVIS_BROWSER_RESEARCH: browserResearch === true ? 'yes' : 'no',
    ASTINUS_PROFESSIONAL_REPLAY: professionalReplay === true ? 'yes' : 'no',
    ASTINUS_PROFESSIONAL_LIVE: 'no',
    ASTINUS_PROFESSIONAL_EXPANDED: 'no',
    ASTINUS_KIOSK_OWNER_REVIEW: 'no',
    TZ: timeZone, JARVIS_HOST: '127.0.0.1', JARVIS_PORT: String(port), JARVIS_ACCESS_TOKEN: accessToken,
    JARVIS_DATA_DIR: dataDir, JARVIS_PROJECT_ROOT: join(dataDir, 'projects'), JARVIS_UPDATE_STAGING: join(dataDir, 'update-staging'),
    JARVIS_UPDATE_REPO: '', JARVIS_ALLOW_NPM_INSTALL: 'no', JARVIS_MAX_RUNS_PER_DAY: '10',
    OPENAI_API_KEY: modelKey, JARVIS_LOCAL_SEMANTIC: 'no', JARVIS_LOCAL_EMBEDDING_DIR: '',
    NEMLIG_ENABLE_LIVE: 'no', NEMLIG_MCP_DIR: '', NEMLIG_MCP_UV: '', NEMLIG_USER: '', NEMLIG_PASS: '',
    GOOGLE_OAUTH_CLIENT_ID: '', GOOGLE_OAUTH_CLIENT_SECRET: '', GOOGLE_OAUTH_REDIRECT_URI: '',
    PUSHOVER_APP_TOKEN: '', PUSHOVER_USER_KEY: '', DISCORD_BOT_TOKEN: '',
    ...(kioskLanPort !== null ? { ASTINUS_KIOSK_LAN_HOST: '127.0.0.1', ASTINUS_KIOSK_LAN_PORT: String(kioskLanPort) } : {}),
    ...(githubHubPort !== null ? { ASTINUS_GITHUB_HUB_API_BASE: `http://127.0.0.1:${githubHubPort}` } : {}),
    ...(ollamaPort !== null ? { OLLAMA_BASE_URL: `http://127.0.0.1:${ollamaPort}`, OLLAMA_MODEL: 'llama3.2:3b' } : {}),
  };
}
