import { createHmac, timingSafeEqual } from 'crypto';

import {
  IDataObject,
  IHookFunctions,
  INodeExecutionData,
  INodeType,
  INodeTypeDescription,
  IWebhookFunctions,
  IWebhookResponseData,
  NodeConnectionTypes,
} from 'n8n-workflow';

/**
 * Instagram Chat Trigger.
 *
 * Receives Instagram Messaging webhooks from Meta (object = "instagram"), answers the
 * verification handshake, optionally validates the X-Hub-Signature-256 header and emits
 * one clean, flattened item per chat event, already filtered by direction and type.
 */

type EventKind = 'message' | 'reaction' | 'postback' | 'seen' | 'referral' | 'handoff';

interface ChatEvent extends IDataObject {
  event: EventKind;
  messageType: string;
  fromMe: boolean;
  direction: 'incoming' | 'outgoing';
  accountId: string;
  contactId: string;
}

const MESSAGE_TYPE_OPTIONS = [
  { name: 'Audio', value: 'audio' },
  { name: 'Deleted', value: 'deleted', description: 'The contact deleted a message' },
  { name: 'Ephemeral (View Once)', value: 'ephemeral' },
  { name: 'File', value: 'file' },
  { name: 'Image', value: 'image' },
  { name: 'Quick Reply', value: 'quick_reply', description: 'A quick reply option was tapped' },
  { name: 'Reel', value: 'reel', description: 'A reel was shared (ig_reel / reel)' },
  { name: 'Share (Post)', value: 'share', description: 'A post / media was shared' },
  { name: 'Story Mention', value: 'story_mention' },
  { name: 'Story Reply', value: 'story_reply', description: 'Text reply to a story' },
  { name: 'Text', value: 'text' },
  { name: 'Unsupported', value: 'unsupported' },
  { name: 'Video', value: 'video' },
];

function toIso(timestamp: unknown): string | undefined {
  const value = Number(timestamp);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  // Meta sends milliseconds, but be tolerant with seconds.
  return new Date(value < 1e12 ? value * 1000 : value).toISOString();
}

function normalizeAttachmentType(type: string): string {
  if (type === 'ig_reel' || type === 'reel') return 'reel';
  return type;
}

function detectMessageType(message: IDataObject): string {
  if (message.is_deleted) return 'deleted';
  if (message.is_unsupported) return 'unsupported';
  if (message.quick_reply) return 'quick_reply';

  const attachments = (message.attachments as IDataObject[] | undefined) ?? [];
  if (attachments.length > 0) {
    return normalizeAttachmentType(String(attachments[0].type ?? 'unknown'));
  }

  const replyTo = message.reply_to as IDataObject | undefined;
  if (replyTo?.story) return 'story_reply';
  if (message.text !== undefined) return 'text';
  if (message.admin_text !== undefined) return 'handoff';
  return 'unknown';
}

/** Collects messaging objects from both payload formats (messaging/standby arrays and changes). */
function extractMessagingEvents(body: IDataObject): Array<{ entry: IDataObject; item: IDataObject; standby: boolean }> {
  const result: Array<{ entry: IDataObject; item: IDataObject; standby: boolean }> = [];
  const entries = (body.entry as IDataObject[] | undefined) ?? [];

  for (const entry of entries) {
    for (const item of (entry.messaging as IDataObject[] | undefined) ?? []) {
      result.push({ entry, item, standby: false });
    }
    for (const item of (entry.standby as IDataObject[] | undefined) ?? []) {
      result.push({ entry, item, standby: true });
    }
    // Format used by the App Dashboard "Test" button and some Instagram Login deliveries.
    for (const change of (entry.changes as IDataObject[] | undefined) ?? []) {
      const field = String(change.field ?? '');
      if (!['messages', 'message_reactions', 'messaging_postbacks', 'messaging_seen', 'messaging_referral', 'standby'].includes(field)) {
        continue;
      }
      const value = change.value as IDataObject | undefined;
      if (value && typeof value === 'object') {
        result.push({ entry, item: value, standby: field === 'standby' });
      }
    }
  }

  return result;
}

function formatEvent(entry: IDataObject, item: IDataObject, standby: boolean): ChatEvent | undefined {
  const accountId = String(entry.id ?? '');
  const senderId = String((item.sender as IDataObject | undefined)?.id ?? '');
  const recipientId = String((item.recipient as IDataObject | undefined)?.id ?? '');
  const timestamp = (item.timestamp as number | undefined) ?? (entry.time as number | undefined);

  const message = item.message as IDataObject | undefined;
  const isEcho = Boolean(message?.is_echo);
  const fromMe = isEcho || (accountId !== '' && senderId === accountId);
  const contactId = fromMe ? recipientId : senderId;

  const base = {
    fromMe,
    direction: (fromMe ? 'outgoing' : 'incoming') as 'incoming' | 'outgoing',
    accountId: fromMe ? senderId || accountId : recipientId || accountId,
    contactId,
    senderId,
    recipientId,
    standby,
    timestamp,
    date: toIso(timestamp),
  };

  if (message) {
    const attachments = ((message.attachments as IDataObject[] | undefined) ?? []).map((attachment) => {
      const payload = (attachment.payload as IDataObject | undefined) ?? {};
      return {
        type: normalizeAttachmentType(String(attachment.type ?? 'unknown')),
        url: (payload.url as string | undefined) ?? null,
        ...(payload.title !== undefined ? { title: payload.title } : {}),
      };
    });
    const replyTo = message.reply_to as IDataObject | undefined;
    const story = replyTo?.story as IDataObject | undefined;
    const quickReply = message.quick_reply as IDataObject | undefined;
    const messageType = detectMessageType(message);

    return {
      event: messageType === 'handoff' ? 'handoff' : 'message',
      messageType,
      ...base,
      messageId: (message.mid as string | undefined) ?? null,
      text: (message.text as string | undefined) ?? null,
      mediaUrl: attachments.find((attachment) => attachment.url)?.url ?? null,
      attachments,
      isEcho,
      isDeleted: Boolean(message.is_deleted),
      isUnsupported: Boolean(message.is_unsupported),
      replyToMessageId: (replyTo?.mid as string | undefined) ?? null,
      story: story ? { id: story.id ?? null, url: story.url ?? null } : null,
      quickReplyPayload: (quickReply?.payload as string | undefined) ?? null,
      referral: (message.referral as IDataObject | undefined) ?? null,
      adminText: (message.admin_text as string | undefined) ?? null,
      handoffReason: (message.handoff_reason as string | undefined) ?? null,
    };
  }

  const reaction = item.reaction as IDataObject | undefined;
  if (reaction) {
    return {
      event: 'reaction',
      messageType: 'reaction',
      ...base,
      messageId: (reaction.mid as string | undefined) ?? null,
      action: (reaction.action as string | undefined) ?? null,
      reaction: (reaction.reaction as string | undefined) ?? null,
      emoji: (reaction.emoji as string | undefined) ?? null,
    };
  }

  const postback = item.postback as IDataObject | undefined;
  if (postback) {
    return {
      event: 'postback',
      messageType: 'postback',
      ...base,
      messageId: (postback.mid as string | undefined) ?? null,
      text: (postback.title as string | undefined) ?? null,
      title: (postback.title as string | undefined) ?? null,
      payload: (postback.payload as string | undefined) ?? null,
    };
  }

  const read = item.read as IDataObject | undefined;
  if (read) {
    return {
      event: 'seen',
      messageType: 'seen',
      ...base,
      messageId: (read.mid as string | undefined) ?? null,
    };
  }

  const referral = item.referral as IDataObject | undefined;
  if (referral) {
    return {
      event: 'referral',
      messageType: 'referral',
      ...base,
      ref: (referral.ref as string | undefined) ?? null,
      source: (referral.source as string | undefined) ?? null,
      referralType: (referral.type as string | undefined) ?? null,
      referral,
    };
  }

  return undefined;
}

function isValidSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header || !header.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const received = header.slice('sha256='.length);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export class InstagramChatTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'Instagram Chat Trigger',
    name: 'instagramChatTrigger',
    icon: 'file:instagram.svg',
    group: ['trigger'],
    version: 1,
    subtitle: '={{$parameter["direction"] === "all" ? "All messages" : $parameter["direction"] === "incoming" ? "Received messages" : "Sent by me"}}',
    description:
      'Starts the workflow when an Instagram Direct (chat) event arrives: messages, reactions, postbacks, seen and referrals, already formatted',
    defaults: {
      name: 'Instagram Chat Trigger',
    },
    inputs: [],
    outputs: [NodeConnectionTypes.Main],
    webhooks: [
      {
        name: 'setup',
        httpMethod: 'GET',
        responseMode: 'onReceived',
        path: 'webhook',
      },
      {
        name: 'default',
        httpMethod: 'POST',
        responseMode: 'onReceived',
        path: 'webhook',
      },
    ],
    properties: [
      {
        displayName:
          'Copy the Production URL above into Meta App Dashboard > Webhooks (object "Instagram") as the Callback URL, use the same Verify Token below and subscribe to the "messages" field (plus "message_reactions", "messaging_postbacks", "messaging_seen" and "messaging_referral" if you want them). The workflow must be active for Meta to verify the URL.',
        name: 'setupNotice',
        type: 'notice',
        default: '',
      },
      {
        displayName: 'Verify Token',
        name: 'verifyToken',
        type: 'string',
        typeOptions: { password: true },
        default: '',
        required: true,
        description:
          'Any secret string. It must be exactly the same as the "Verify Token" typed in the Meta App Dashboard when configuring the Callback URL.',
      },
      {
        displayName: 'App Secret',
        name: 'appSecret',
        type: 'string',
        typeOptions: { password: true },
        default: '',
        description:
          'Optional. If set, the X-Hub-Signature-256 header is validated and requests not signed by Meta are rejected. Use the App Secret of the app that sends the webhooks (Instagram App Secret for Instagram Login, Meta App Secret for Facebook / Unified Login).',
      },
      {
        displayName: 'Messages From',
        name: 'direction',
        type: 'options',
        options: [
          {
            name: 'Contacts Only (Received)',
            value: 'incoming',
            description: 'Only what customers send to your account. Ignores your own messages (echoes).',
          },
          {
            name: 'Me Only (Sent)',
            value: 'outgoing',
            description: 'Only messages sent by your account (echo), from the app, the Instagram app or the API',
          },
          {
            name: 'Everyone',
            value: 'all',
            description: 'Both received and sent messages',
          },
        ],
        default: 'incoming',
      },
      {
        displayName: 'Events',
        name: 'events',
        type: 'multiOptions',
        options: [
          { name: 'Handoff (Admin Text)', value: 'handoff', description: 'Conversation handed off by a Meta app (admin_text / handoff_reason)' },
          { name: 'Message', value: 'message', description: 'Text, media, shares, story replies/mentions, quick replies, deletions…' },
          { name: 'Postback', value: 'postback', description: 'Icebreaker or template button tapped' },
          { name: 'Reaction', value: 'reaction', description: 'Contact reacted / unreacted to a message' },
          { name: 'Referral', value: 'referral', description: 'An ig.me link with a ref parameter was opened' },
          { name: 'Seen', value: 'seen', description: 'Message read by the recipient' },
        ],
        default: ['message'],
        description: 'Which chat events start the workflow. Leave empty to accept all.',
      },
      {
        displayName: 'Message Types',
        name: 'messageTypes',
        type: 'multiOptions',
        options: MESSAGE_TYPE_OPTIONS,
        default: [],
        displayOptions: {
          show: {
            events: ['message'],
          },
        },
        description: 'Only trigger for these message types. Leave empty to accept all types.',
      },
      {
        displayName: 'Options',
        name: 'options',
        type: 'collection',
        placeholder: 'Add option',
        default: {},
        options: [
          {
            displayName: 'Ignore Standby Events',
            name: 'ignoreStandby',
            type: 'boolean',
            default: false,
            description: 'Whether to ignore events received while another app controls the conversation (Handover Protocol)',
          },
          {
            displayName: 'Include Raw Payload',
            name: 'includeRaw',
            type: 'boolean',
            default: false,
            description: 'Whether to add the original Meta event under the "raw" key',
          },
          {
            displayName: 'Only From Contact IDs',
            name: 'contactIds',
            type: 'string',
            default: '',
            placeholder: '1234567890, 9876543210',
            description: 'Comma-separated IGSIDs. If set, only conversations with these contacts trigger the workflow (useful for testing).',
          },
        ],
      },
    ],
  };

  /**
   * The Callback URL is configured once per app in the Meta App Dashboard (it cannot be
   * registered per workflow with the account token), so there is nothing to create or
   * delete here. Meta verifies the URL through the GET handshake handled in webhook().
   */
  webhookMethods = {
    default: {
      async checkExists(this: IHookFunctions): Promise<boolean> {
        return true;
      },
      async create(this: IHookFunctions): Promise<boolean> {
        return true;
      },
      async delete(this: IHookFunctions): Promise<boolean> {
        return true;
      },
    },
  };

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    const webhookName = this.getWebhookName();
    const res = this.getResponseObject();

    // 1. Verification handshake (GET).
    if (webhookName === 'setup') {
      const query = this.getQueryData() as IDataObject;
      const verifyToken = this.getNodeParameter('verifyToken') as string;
      if (query['hub.mode'] === 'subscribe' && query['hub.verify_token'] === verifyToken) {
        res.status(200).send(String(query['hub.challenge'] ?? '')).end();
      } else {
        res.status(403).send('Verify token mismatch').end();
      }
      return { noWebhookResponse: true };
    }

    // 2. Event notification (POST).
    const req = this.getRequestObject();
    const appSecret = this.getNodeParameter('appSecret', '') as string;
    if (appSecret) {
      const signature = this.getHeaderData()['x-hub-signature-256'] as string | undefined;
      if (!isValidSignature((req as any).rawBody as Buffer | undefined, signature, appSecret)) {
        res.status(403).send('Invalid signature').end();
        return { noWebhookResponse: true };
      }
    }

    const body = this.getBodyData() as IDataObject;
    if (body.object !== 'instagram') {
      return { webhookResponse: 'EVENT_RECEIVED' };
    }

    const direction = this.getNodeParameter('direction', 'incoming') as string;
    const events = this.getNodeParameter('events', []) as string[];
    const messageTypes = this.getNodeParameter('messageTypes', []) as string[];
    const options = this.getNodeParameter('options', {}) as IDataObject;
    const contactIds = String(options.contactIds ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

    const items: INodeExecutionData[] = [];

    for (const { entry, item, standby } of extractMessagingEvents(body)) {
      if (standby && options.ignoreStandby) continue;

      const formatted = formatEvent(entry, item, standby);
      if (!formatted) continue;

      if (direction === 'incoming' && formatted.fromMe) continue;
      if (direction === 'outgoing' && !formatted.fromMe) continue;
      if (events.length > 0 && !events.includes(formatted.event)) continue;
      if (
        formatted.event === 'message' &&
        messageTypes.length > 0 &&
        !messageTypes.includes(formatted.messageType)
      ) {
        continue;
      }
      if (contactIds.length > 0 && !contactIds.includes(formatted.contactId)) continue;

      if (options.includeRaw) {
        formatted.raw = item;
      }
      items.push({ json: formatted });
    }

    // Meta only needs a 200. Skip the execution when nothing passed the filters.
    if (items.length === 0) {
      return { webhookResponse: 'EVENT_RECEIVED' };
    }

    return {
      webhookResponse: 'EVENT_RECEIVED',
      workflowData: [items],
    };
  }
}
