# Changelog

## [0.1.0]

- First Pi Roam release: the `search` and `fetch` agent tools through the DeepSeek Search and Fetch APIs, switched per
  place under Settings. The API address and a DeepSeek API key are configured in the seeded **Web tools settings**
  thing; the key is saved in Pi's vault (`pi.secrets`) through `pi.auth`'s sign-in form, and the session's DeepSeek
  model provider is reused for the official endpoint when no key is saved.
