# Contributing

Thanks for helping. Bug reports, questions and pull requests are welcome.

- **Bugs:** open an issue with the SDK version, the runtime version, what you called and what came back. Include the `request_id` of the error if there is one. Never include keys.
- **Changes:** open an issue first for anything larger than a fix, so we can agree on the API.
- **Before a pull request:**
  - `npm run typecheck`
  - `npm ci && npm test`
- **Style:** match the code around you. Public functions have a doc comment that says what they do for the caller.
- **API coverage:** the route list in the tests comes from the Billstrato API definition. If a route is missing, open an issue rather than calling it by hand.

By contributing you agree that your contribution is licensed under the MIT license of this repository.
