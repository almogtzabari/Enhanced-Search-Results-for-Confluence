# Privacy policy for Enhanced Search Results for Confluence

Updated December 22, 2026. This policy covers the Chrome and Firefox extensions.

## Search and page access

The extension checks tab URLs to identify the Confluence sites you configure. On those sites, it uses your existing browser session to request search results, page details, user and space information, and images from Confluence. Requests may include search terms, filters, page identifiers and URLs. The extension uses these details to show results, page relationships, contributor names and the page launcher. Your Confluence service controls your access to these records.

## Optional AI features

You can use search without enabling AI. If you enable AI, the extension uses your API key to authenticate directly to the OpenAI API by default, or to the compatible API endpoint you configure. Choose a provider authorized to process the content you use. Check the endpoint before saving your key or using AI.

- When you request a summary, the extension sends the selected page's content, title, URL, contributor name, dates, space and parent page information, together with the instructions for the summary. This can include names, internal links, confidential text and your custom prompt.
- When you ask a follow-up question, the extension sends the question and conversation context, which can include the original page content and previous answers. Review stored conversations before changing providers.
- In version 2.1.0, after you save your connection, the extension can refresh the list of models during use, normally once a day or when you request a refresh. The request authenticates with your API key and contains no page content or chat history.
- Test model sends a short fixed prompt, the selected model and any applicable reasoning setting. The test contains no Confluence content or chat history. Your provider may charge for it.

The provider receives network information such as your IP address when it processes requests. Its policies and your account settings govern how it handles and retains data. Clearing local data does not delete information already sent to Confluence or an AI provider.

## Storage and control

The extension stores saved searches, summaries and conversations in your browser profile. These records can include page identifiers, URLs, page content and prompts. The extension uses local storage for the API key and custom prompt. Version 2.1.0 also keeps new model selections and the model cache on the device. Older versions may have saved an API key or model preference to browser sync storage. The settings page attempts to migrate legacy API keys to local storage.

The browser may sync configured domains, the API endpoint, AI settings and display preferences between your devices if you use browser sync. Your browser provider controls that service. Local storage is accessible to people with access to your browser profile.

You can turn AI off, clear the key and save your settings, delete saved searches, or clear follow-up conversations. Turning AI off does not erase existing records. Local records may remain until replaced or deleted. You can remove extension data using your browser's extension controls. Manage synchronized data through your browser's sync settings.

## Use and sharing

The extension does not route searches, page content or credentials through a developer-operated server. The developer does not sell this data, use it for advertising or credit decisions, or send it to analytics services. The extension uses it to provide the search, display, configuration and AI features described above.

For privacy questions, contact enhancedconfluence@gmail.com. Do not include API keys or private page content in support requests.
