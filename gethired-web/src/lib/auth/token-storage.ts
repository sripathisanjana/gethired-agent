const ACCESS_TOKEN_KEY = "gethired_access_token";
const REFRESH_TOKEN_KEY = "gethired_refresh_token";
const ACTIVE_CONVERSATION_PREFIX = "gethired_ai_conv_";

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function getAccessToken(): string | null {
  if (!isBrowser()) return null;
  return window.localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function setAccessToken(token: string | null): void {
  if (!isBrowser()) return;
  if (token) window.localStorage.setItem(ACCESS_TOKEN_KEY, token);
  else window.localStorage.removeItem(ACCESS_TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  if (!isBrowser()) return null;
  return window.localStorage.getItem(REFRESH_TOKEN_KEY);
}

export function setRefreshToken(token: string | null): void {
  if (!isBrowser()) return;
  if (token) window.localStorage.setItem(REFRESH_TOKEN_KEY, token);
  else window.localStorage.removeItem(REFRESH_TOKEN_KEY);
}

export function saveAuthTokens(accessToken: string, refreshToken: string): void {
  setAccessToken(accessToken);
  setRefreshToken(refreshToken);
}

export function clearAuthTokens(): void {
  setAccessToken(null);
  setRefreshToken(null);
}

export function getSavedConversationId(resumeId: string): string | null {
  if (!isBrowser()) return null;
  return window.localStorage.getItem(`${ACTIVE_CONVERSATION_PREFIX}${resumeId}`);
}

export function setSavedConversationId(resumeId: string, conversationId: string | null): void {
  if (!isBrowser()) return;
  const key = `${ACTIVE_CONVERSATION_PREFIX}${resumeId}`;
  if (conversationId) window.localStorage.setItem(key, conversationId);
  else window.localStorage.removeItem(key);
}
