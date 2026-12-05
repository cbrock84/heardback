# Add Heardback to your site

Run the Heardback app once (see "Run it yourself" in the README), then add the button to any site
with one line. No porting, no build step.

1. Open the app and finish setup (choose the admin password).
2. Go to **Settings > Install**, copy the snippet, and list your site under **Sites that may send
   feedback** (for example `https://app.example.com`). Reports from other sites are refused.
3. Add the snippet to your pages, by hand or with one of the no-code options below.

```html
<script src="https://feedback.example.com/embed.js" async></script>
```

The button sits in its own shadow root, so your styles do not reach it and its styles do not reach
your page. Reporters give an email in the form so they hear back when it ships.

## No-code options

| Where your site runs | How |
|---|---|
| Behind Cloudflare (any plan) | Deploy the injector Worker (below). It adds the snippet to every HTML page at the edge. |
| Cloudflare Zaraz | Zaraz > Tools > Add new tool > Custom HTML. Paste the snippet, trigger Pageview. |
| Google Tag Manager | Tags > New > Custom HTML. Paste the snippet, trigger All Pages, publish. |
| Netlify | Site configuration > Build & deploy > Post processing > Snippet injection > Add snippet, before `</body>`. |
| WordPress | Any header-and-footer plugin, footer section. Or `wp_footer` in your theme. |
| Shopify | Online Store > Themes > Edit code > `theme.liquid`, before `</body>`. |
| Anything else | Paste the snippet before `</body>` in your layout. |

### Cloudflare injector

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/cbrock84/heardback/tree/main/injector)

1. Use the button. Set `HEARDBACK_URL` to your Heardback app's address.
2. Workers & Pages > heardback-injector > Settings > Domains & Routes > Add > Route:
   `www.example.com/*`, zone `example.com`.
3. Optional: `EXCLUDE`, a regular expression of paths to skip, for example `^/(admin|checkout)`.
4. In Heardback, add your site's origin (for example `https://www.example.com`) under Settings > Install.

The injector only touches `text/html` GET responses, and adds your Heardback address to the page's
Content-Security-Policy where the widget needs it. Code: `injector/worker.js`.
A policy that uses `'strict-dynamic'` ignores host allowlists: add the snippet to your layout with
your nonce instead of using the injector.

## Show a guide on your docs site

List the docs site under **Sites that may send feedback**, then put this where a guide's steps should
appear. It shows the same steps people see under the ? button.

```html
<div data-heardback-guide="/projects/"></div>
<script src="https://feedback.example.com/guide-embed.js" async></script>
```

## Content-Security-Policy

With a strict policy, allow your Heardback address in `script-src`, `style-src`, `connect-src` and
`img-src` (plus `data:` and `blob:` in `img-src` for the screenshot preview). The injector does this
for you.

## Know who is reporting (optional)

Signed-in apps can skip the email field and show "your feedback is in" on the site when a report
ships. Your server signs the person's email with the identity key from **Settings > Install**
(HMAC-SHA256, hex). Keep the key on the server.

```html
<script src="https://feedback.example.com/embed.js" async
  data-email="ana@example.com" data-signature="<hmac>"></script>
```

Or after sign-in: `Heardback.identify(email, signature)`. `Heardback.open()` opens the form from your
own button.

```js
// Node
import { createHmac } from 'node:crypto';
const signature = createHmac('sha256', process.env.HEARDBACK_IDENTITY_KEY).update(user.email).digest('hex');
```

```python
# Python
import hmac, hashlib, os
signature = hmac.new(os.environ["HEARDBACK_IDENTITY_KEY"].encode(), user.email.encode(), hashlib.sha256).hexdigest()
```

```php
// PHP
$signature = hash_hmac('sha256', $user->email, getenv('HEARDBACK_IDENTITY_KEY'));
```

```ruby
# Ruby
signature = OpenSSL::HMAC.hexdigest('SHA256', ENV['HEARDBACK_IDENTITY_KEY'], user.email)
```

Without a signature the form asks for an email. A wrong signature is refused, so check the key if reports fail.
