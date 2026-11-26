---
title: Credentials Configuration
description: How to configure Instagram OAuth2 and Access Token credentials in n8n.
sidebar:
  order: 4
---

# Credentials Configuration

The node supports three authentication types: **OAuth2 (Business Login)**, **Access Token (Direct / Long-Lived Token)** and **Unified Login (Instagram or Facebook Login)**.

---

## 1. Instagram OAuth2 API (Recommended)

OAuth2 is the recommended approach for automated token refreshing and standard Meta authorization flow.

### Credential Fields

| Field | Description | Default Value |
| :--- | :--- | :--- |
| **Client ID** | Instagram App ID from Meta Dashboard | *(Required)* |
| **Client Secret** | Instagram App Secret from Meta Dashboard | *(Required)* |
| **Scope** | Comma-separated list of OAuth permissions | `instagram_business_basic, instagram_business_content_publish, instagram_business_manage_messages, instagram_business_manage_comments` |
| **API Version** | Meta Graph API Version | `v26.0` |
| **Base URL** | Instagram Graph API Endpoint | `https://graph.instagram.com` |

### How to Connect

1. In n8n, go to **Credentials** > **New Credential**.
2. Select **Instagram OAuth2 API (Business Login)**.
3. Paste your **Client ID** and **Client Secret**.
4. Click **Connect my account** (or **Sign in with Instagram**).
5. A popup window will prompt you to log into Instagram and grant the requested permissions.
6. Click **Save**.

---

## 2. Instagram Access Token API

If you generate direct User Access Tokens or Long-Lived Tokens (valid for 60 days) via Meta Graph API Explorer or custom token workflows, use this credential type.

### Credential Fields

| Field | Description | Default Value |
| :--- | :--- | :--- |
| **Access Token** | Short-lived or 60-day Long-Lived User Access Token | *(Required)* |
| **API Version** | Meta Graph API Version | `v26.0` |
| **Base URL** | Instagram Graph API Endpoint | `https://graph.instagram.com` |

:::tip[Long-Lived Tokens]
Short-lived Instagram user tokens expire after 1 hour. You can exchange them for 60-day long-lived tokens using Meta's `access_token` exchange endpoint or custom workflows.
:::

---

## 3. Instagram Unified Login OAuth2 API

Use this credential for the **Instagram API with Unified Login**, where clients connect by logging in with either Instagram or Facebook. No Facebook Page is required, but the Instagram account must belong to a business portfolio.

It differs from the other two credentials in three ways:

- Requests go to `https://graph.facebook.com` instead of `https://graph.instagram.com`.
- The token is a **Business Integration System User Access Token**. It belongs to the business portfolio, not to the person who logged in.
- Permissions come from a **login configuration** (`config_id`) created in the App Dashboard, not from a scope list. Permission names use the `instagram_*` family (`instagram_basic`, `instagram_content_publish`, `instagram_manage_comments`, `instagram_manage_messages`, `instagram_manage_insights`).

### Credential Fields

| Field | Description | Default Value |
| :--- | :--- | :--- |
| **Client ID** | **Meta App ID** (not the Instagram App ID) | *(Required)* |
| **Client Secret** | **Meta App Secret** (not the Instagram App Secret) | *(Required)* |
| **Configuration ID** | ID of the Unified Login configuration from the App Dashboard | *(Required)* |
| **Instagram Account ID** | Instagram professional account to use. Leave empty to auto-detect when exactly one account was shared | *(Empty)* |
| **API Version** | Meta Graph API Version | `v27.0` |
| **Base URL** | Graph API Endpoint | `https://graph.facebook.com` |

### How to Connect

1. In the Meta App Dashboard, create a Unified Login configuration with the permissions and assets your workflows need.
2. In n8n, create a new **Instagram Unified Login OAuth2 API** credential and copy its **OAuth Redirect URL**.
3. Save that URL as the configuration's **Redirect URL**. It must be HTTPS and match exactly.
4. Paste the **Meta App ID**, **Meta App Secret** and **Configuration ID** into the credential.
5. Click **Connect my account**, log in with Instagram or Facebook, select the business portfolio and the Instagram account to share, and approve the permissions.
6. In the Instagram node, set **Authentication** to **Unified Login (Instagram or Facebook Login)**.

### How the node handles `/me`

With a Unified Login token, `/me` returns the business integration system user, not the Instagram account. The node therefore replaces `/me` with the Instagram account ID in every built-in operation (Get Me, Send Message, Get Conversations, and operations where **User ID** is `me`).

The **Custom API Request** resource is the exception: it sends the path exactly as typed, so you can call `/me/assigned_instagram_accounts` to list the shared accounts. Use the explicit Instagram account ID in custom paths.

:::note[Token expiry]
The token lifetime is chosen when you create the configuration in the App Dashboard. If the token expires or the client removes your app from their business portfolio, reconnect the credential.
:::
