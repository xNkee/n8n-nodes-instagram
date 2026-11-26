import {
  ICredentialTestRequest,
  ICredentialType,
  INodeProperties,
} from 'n8n-workflow';

/**
 * Instagram API with Unified Login.
 *
 * Clients log in with Instagram or Facebook through a login configuration (config_id)
 * created in the Meta App Dashboard. The app receives a Business Integration System User
 * Access Token and calls graph.facebook.com using the Instagram account ID in the path.
 */
export class InstagramUnifiedLoginOAuth2Api implements ICredentialType {
  name = 'instagramUnifiedLoginOAuth2Api';
  extends = ['oAuth2Api'];
  displayName = 'Instagram Unified Login OAuth2 API';
  documentationUrl =
    'https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login';
  icon = 'file:instagram.svg' as const;

  properties: INodeProperties[] = [
    {
      displayName: 'Grant Type',
      name: 'grantType',
      type: 'hidden',
      default: 'authorizationCode',
    },
    {
      displayName: 'Authorization URL',
      name: 'authUrl',
      type: 'hidden',
      default: 'https://www.facebook.com/dialog/oauth',
    },
    {
      displayName: 'Access Token URL',
      name: 'accessTokenUrl',
      type: 'hidden',
      default: '=https://graph.facebook.com/{{$self["apiVersion"] || "v27.0"}}/oauth/access_token',
    },
    {
      displayName: 'Client ID (Meta App ID)',
      name: 'clientId',
      type: 'string',
      default: '',
      required: true,
      description:
        'Your Meta App ID (App Dashboard > App settings > Basic). Do NOT use the Instagram App ID.',
    },
    {
      displayName: 'Client Secret (Meta App Secret)',
      name: 'clientSecret',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      required: true,
      description:
        'Your Meta App Secret (App Dashboard > App settings > Basic). Do NOT use the Instagram App Secret.',
    },
    {
      displayName: 'Configuration ID',
      name: 'configId',
      type: 'string',
      default: '',
      required: true,
      description:
        'The ID of the Unified Login configuration created in the App Dashboard. It defines the permissions and assets your app asks for. Its Redirect URL must match the OAuth Redirect URL shown above exactly.',
    },
    {
      displayName: 'Instagram Account ID',
      name: 'instagramAccountId',
      type: 'string',
      default: '',
      description:
        'ID of the Instagram professional account to use. Leave empty to auto-detect it when exactly one account was shared during login (via /me/assigned_instagram_accounts).',
    },
    {
      // Permissions come from the configuration (config_id), not from a scope parameter.
      displayName: 'Scope',
      name: 'scope',
      type: 'hidden',
      default: '',
    },
    {
      displayName: 'Auth URI Query Parameters',
      name: 'authQueryParameters',
      type: 'hidden',
      default: '=config_id={{$self["configId"]}}&response_type=code',
    },
    {
      displayName: 'Authentication',
      name: 'authentication',
      type: 'hidden',
      default: 'body',
    },
    {
      displayName: 'API Version',
      name: 'apiVersion',
      type: 'string',
      default: 'v27.0',
      description: 'Meta Graph API version to use (e.g. v27.0)',
    },
    {
      displayName: 'Base URL',
      name: 'baseUrl',
      type: 'string',
      default: 'https://graph.facebook.com',
      description: 'Graph API Base URL for Unified Login',
    },
  ];

  // With this token, /me returns the business integration system user (not the Instagram account).
  test: ICredentialTestRequest = {
    request: {
      baseURL:
        '={{$credentials.baseUrl || "https://graph.facebook.com"}}/{{$credentials.apiVersion || "v27.0"}}',
      url: '/me',
      qs: {
        fields: 'id,client_business_id',
      },
    },
  };
}
