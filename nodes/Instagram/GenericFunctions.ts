import {
  IDataObject,
  IExecuteFunctions,
  IHookFunctions,
  IHttpRequestMethods,
  IHttpRequestOptions,
  ILoadOptionsFunctions,
  NodeApiError,
  NodeOperationError,
  sleep,
} from 'n8n-workflow';

type InstagramRequestContext = IExecuteFunctions | ILoadOptionsFunctions | IHookFunctions;

export const UNIFIED_LOGIN_CREDENTIAL = 'instagramUnifiedLoginOAuth2Api';

// Maps the node's "Authentication" parameter value to its credential type name
const CREDENTIAL_BY_AUTHENTICATION = new Map<string, string>([
  ['oAuth2', 'instagramOAuth2Api'],
  ['accessToken', 'instagramApi'],
  ['unifiedLogin', UNIFIED_LOGIN_CREDENTIAL],
]);

const DEFAULT_BASE_URL: Record<string, string> = {
  instagramOAuth2Api: 'https://graph.instagram.com',
  instagramApi: 'https://graph.instagram.com',
  [UNIFIED_LOGIN_CREDENTIAL]: 'https://graph.facebook.com',
};

const DEFAULT_API_VERSION: Record<string, string> = {
  instagramOAuth2Api: 'v26.0',
  instagramApi: 'v26.0',
  [UNIFIED_LOGIN_CREDENTIAL]: 'v27.0',
};

// Matches "/me" as a whole path segment: "/me", "/me/media", "/me?fields=id"
const ME_SEGMENT = /^\/me(?=$|[/?])/;

const unifiedAccountIdCache = new WeakMap<object, Promise<string>>();

/**
 * Resolves which credential type the node is configured to use, based on the
 * "Authentication" parameter. Falls back to probing when the parameter is unavailable.
 */
export async function getCredentialType(this: InstagramRequestContext): Promise<string> {
  let authentication: string | undefined;
  try {
    authentication = (this as IExecuteFunctions).getNodeParameter('authentication', 0) as string;
  } catch {
    authentication = undefined;
  }

  const mappedCredentialType = authentication
    ? CREDENTIAL_BY_AUTHENTICATION.get(authentication)
    : undefined;
  if (mappedCredentialType) {
    return mappedCredentialType;
  }

  try {
    await this.getCredentials('instagramOAuth2Api');
    return 'instagramOAuth2Api';
  } catch {
    return 'instagramApi';
  }
}

export async function isUnifiedLogin(this: InstagramRequestContext): Promise<boolean> {
  return (await getCredentialType.call(this)) === UNIFIED_LOGIN_CREDENTIAL;
}

function buildUrl(credentialType: string, credentials: IDataObject, endpoint: string): string {
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
    return endpoint;
  }
  const baseUrl = (credentials?.baseUrl as string) || DEFAULT_BASE_URL[credentialType];
  const apiVersion = (credentials?.apiVersion as string) || DEFAULT_API_VERSION[credentialType];
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${baseUrl.replace(/\/$/, '')}/${apiVersion.replace(/^\/|\/$/g, '')}${cleanEndpoint}`;
}

function toNodeApiError(context: InstagramRequestContext, error: any): NodeApiError {
  if (error.response?.body?.error) {
    const metaError = error.response.body.error;
    const message = metaError.message || error.message;
    const errorSubcode = metaError.error_subcode ? ` (Subcode: ${metaError.error_subcode})` : '';
    const errorUserMsg = metaError.error_user_msg ? ` Details: ${metaError.error_user_msg}` : '';
    const formattedMessage = `[Meta Instagram API] ${message}${errorSubcode}${errorUserMsg}`;

    return new NodeApiError(context.getNode(), error, {
      message: formattedMessage,
      description: `Code: ${metaError.code || metaError.type || 'Unknown'}, fbtrace_id: ${metaError.fbtrace_id || 'N/A'}`,
    });
  }

  return new NodeApiError(context.getNode(), error);
}

/**
 * Unified Login only: returns the Instagram professional account ID to use in request paths.
 * Uses the ID set on the credential, otherwise auto-detects it when exactly one account
 * was shared with the app.
 */
export async function getUnifiedLoginAccountId(this: InstagramRequestContext): Promise<string> {
  const cached = unifiedAccountIdCache.get(this);
  if (cached) {
    return await cached;
  }

  // Account picked in the node ("Instagram Account" field) wins over the credential setting
  let nodeAccountId = '';
  try {
    const value = (this as IExecuteFunctions).getNodeParameter('instagramAccountId', 0, '');
    // Load-options/hook contexts take (name, fallback), so ignore non-string fallbacks
    nodeAccountId = typeof value === 'string' ? value.trim() : '';
  } catch {
    nodeAccountId = '';
  }
  if (nodeAccountId) {
    return nodeAccountId;
  }

  const lookup = (async () => {
    const credentials = await this.getCredentials(UNIFIED_LOGIN_CREDENTIAL);
    const configuredId = ((credentials.instagramAccountId as string) || '').trim();
    if (configuredId) {
      return configuredId;
    }

    let response: any;
    try {
      response = await this.helpers.httpRequestWithAuthentication.call(
        this,
        UNIFIED_LOGIN_CREDENTIAL,
        {
          method: 'GET',
          url: buildUrl(UNIFIED_LOGIN_CREDENTIAL, credentials, '/me/assigned_instagram_accounts'),
          qs: { fields: 'id,username' },
          json: true,
        },
      );
    } catch (error: any) {
      throw toNodeApiError(this, error);
    }

    const accounts = (response?.data as Array<{ id: string; username?: string }>) || [];

    if (accounts.length === 0) {
      throw new NodeOperationError(
        this.getNode(),
        'No Instagram account is shared with this app. Reconnect the credential and select an Instagram account during login (the instagram_basic permission is required).',
      );
    }

    if (accounts.length > 1) {
      const list = accounts
        .map((account) => `${account.username || 'unknown'} (${account.id})`)
        .join(', ');
      throw new NodeOperationError(
        this.getNode(),
        `Several Instagram accounts are shared with this app: ${list}. Choose one in the node's "Instagram Account" field (or set "Instagram Account ID" on the credential).`,
      );
    }

    return accounts[0].id;
  })();

  unifiedAccountIdCache.set(this, lookup);
  // Do not keep a failed lookup cached, so the next call can retry
  lookup.catch(() => unifiedAccountIdCache.delete(this));
  return await lookup;
}

/**
 * Performs an authenticated Graph API request.
 *
 * With Unified Login, "/me" refers to the business integration system user rather than
 * the Instagram account, so a leading "/me" segment is replaced with the Instagram
 * account ID. Pass `rawEndpoint: true` in `options` to send the endpoint untouched.
 */
export async function instagramApiRequest(
  this: InstagramRequestContext,
  method: IHttpRequestMethods,
  endpoint: string,
  body: IDataObject = {},
  qs: IDataObject = {},
  options: IDataObject = {},
): Promise<any> {
  const { rawEndpoint, ...requestOverrides } = options;
  const credentialType = await getCredentialType.call(this);
  const credentials = await this.getCredentials(credentialType);

  let resolvedEndpoint = endpoint;
  if (credentialType === UNIFIED_LOGIN_CREDENTIAL && !rawEndpoint) {
    const normalized = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    if (ME_SEGMENT.test(normalized)) {
      const accountId = await getUnifiedLoginAccountId.call(this);
      resolvedEndpoint = normalized.replace(ME_SEGMENT, `/${accountId}`);
    }
  }

  const requestOptions: IHttpRequestOptions = {
    method,
    url: buildUrl(credentialType, credentials, resolvedEndpoint),
    qs,
    body,
    json: true,
    ...requestOverrides,
  };

  // If body is empty for GET or DELETE, remove it to avoid unexpected payloads
  if (['GET', 'HEAD', 'DELETE'].includes(method) && Object.keys(body).length === 0) {
    delete requestOptions.body;
  }

  try {
    return await this.helpers.httpRequestWithAuthentication.call(
      this,
      credentialType,
      requestOptions,
    );
  } catch (error: any) {
    throw toNodeApiError(this, error);
  }
}

export async function instagramApiRequestAllItems(
  this: IExecuteFunctions | ILoadOptionsFunctions,
  propertyName: string,
  method: IHttpRequestMethods,
  endpoint: string,
  body: IDataObject = {},
  qs: IDataObject = {},
  limit?: number,
): Promise<any[]> {
  const returnData: any[] = [];
  let responseData: any;
  const query = { ...qs };

  let nextUrl: string | undefined = undefined;

  do {
    if (nextUrl) {
      responseData = await instagramApiRequest.call(this, 'GET', nextUrl, {}, {});
    } else {
      responseData = await instagramApiRequest.call(this, method, endpoint, body, query);
    }

    const items = propertyName ? responseData[propertyName] : responseData.data;

    if (Array.isArray(items)) {
      returnData.push(...items);
    } else if (items) {
      returnData.push(items);
    }

    if (limit && returnData.length >= limit) {
      return returnData.slice(0, limit);
    }

    nextUrl = responseData.paging?.next;
  } while (nextUrl);

  return returnData;
}

export async function pollMediaContainerStatus(
  this: IExecuteFunctions,
  containerId: string,
  maxAttempts: number = 30,
  delayMs: number = 4000,
): Promise<void> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const statusResponse = await instagramApiRequest.call(
      this,
      'GET',
      `/${containerId}`,
      {},
      { fields: 'id,status_code,status' },
    );

    const statusCode = statusResponse.status_code;

    if (statusCode === 'FINISHED') {
      return;
    }

    if (statusCode === 'ERROR' || statusCode === 'EXPIRED') {
      const errorMessage = statusResponse.status || `Container upload failed with status ${statusCode}`;
      throw new NodeOperationError(
        this.getNode(),
        `Instagram Media Container Processing Error: ${errorMessage}`,
      );
    }

    // Still IN_PROGRESS or PUBLISHED
    if (attempt < maxAttempts) {
      await sleep(delayMs);
    }
  }

  throw new NodeOperationError(
    this.getNode(),
    `Instagram media container ${containerId} did not finish processing within ${(maxAttempts * delayMs) / 1000} seconds. Try publishing again or check media URL.`,
  );
}

export async function getResolvedUserId(
  this: IExecuteFunctions,
  specifiedUserId?: string,
): Promise<string> {
  if (specifiedUserId && specifiedUserId.trim() !== '' && specifiedUserId.trim().toLowerCase() !== 'me') {
    return specifiedUserId.trim();
  }

  if (await isUnifiedLogin.call(this)) {
    return await getUnifiedLoginAccountId.call(this);
  }

  // Fetch current user id via /me
  const meResponse = await instagramApiRequest.call(this, 'GET', '/me', {}, { fields: 'id,user_id,username' });
  return meResponse.id || meResponse.user_id || 'me';
}

export function resolveParameterList(
  this: IExecuteFunctions,
  itemIndex: number,
  allDefaultValue: string,
  paramName: string = 'fields',
  modeParamName: string = 'fieldsMode',
): string {
  const mode = this.getNodeParameter(modeParamName, itemIndex, 'all') as string;
  if (mode === 'all') {
    return allDefaultValue;
  }
  const selected = (this.getNodeParameter(paramName, itemIndex, []) as string[]).join(',');
  return selected || allDefaultValue;
}


/**
 * Unified Login only: lists the Instagram professional accounts shared with the app
 * (GET /me/assigned_instagram_accounts), for the node's account selector.
 */
export async function getUnifiedLoginAccounts(
  this: ILoadOptionsFunctions,
): Promise<Array<{ name: string; value: string; description?: string }>> {
  const credentials = await this.getCredentials(UNIFIED_LOGIN_CREDENTIAL);
  const accounts: Array<{ id: string; username?: string; name?: string }> = [];
  let url: string | undefined = buildUrl(
    UNIFIED_LOGIN_CREDENTIAL,
    credentials,
    '/me/assigned_instagram_accounts',
  );
  let qs: IDataObject = { fields: 'id,username,name', limit: 100 };

  try {
    while (url) {
      const response: any = await this.helpers.httpRequestWithAuthentication.call(
        this,
        UNIFIED_LOGIN_CREDENTIAL,
        { method: 'GET', url, qs, json: true },
      );
      accounts.push(...((response?.data as typeof accounts) || []));
      url = response?.paging?.next as string | undefined;
      qs = {};
    }
  } catch (error: any) {
    throw toNodeApiError(this, error);
  }

  const options = accounts
    .map((account) => ({
      name: account.username ? `@${account.username}` : account.name || account.id,
      value: account.id,
      description: `ID: ${account.id}`,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return [
    {
      name: 'From Credential / Auto-Detect',
      value: '',
      description: 'Use the "Instagram Account ID" set on the credential, or the only shared account',
    },
    ...options,
  ];
}
