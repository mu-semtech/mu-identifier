# mu-identifier

An HTTP proxy for identifying sessions so microservices can act on them.

The mu-identifier doesn't have much information on the user's session.  It identifies a specific Browser Agent (a specific browser on a specific device) so other services can attach information to them.  The session identifier is passed through the `MU-SESSION-ID` header to the backend services. The identifier is also responsible for other things in which we detect the user, currently caching the access rights of the current user.

## Tutorials

### Add the identifier to a stack

The mu-identifier is the place where requests arrive.  The identifier is published on port 80 on servers which only run one application.  A development environment could be an example.

Add the identifier to the services block of your docker-compose.yml

    services:
      identifier:
        image: semtech/mu-identifier:1.9.1
        links:
           - dispatcher:dispatcher

As a primitive, the identifier will forward all requests to the dispatcher.  This snippet is sufficient to add the identifier to a stack.

## How-to guides

### How to make a stack accessible from an external host (CORS)

Cross Origin Resource Sharing is a method which allows a browser visiting domain A to use an API on domain B.

When an external site is being used as an API, the browser sends an OPTIONS request and checks the `Access-Control-Allow-Origin` header for a valid remote source.  `*` is used as a value to allow access from all remote hosts.  That's what we'll use in this example.

NOTE: There are some caveats to our approach.  In order to pass the coookie through some extra headers may need to be sent (common are `access-control-allow-headers: content-type,accept` and `access-control-allow-methods: *`).  If you need support for this, create a PR or discuss in an issue.

The identifier can add this header to any response.  We do this by setting the `DEFAULT_ACCESS_CONTROL_ALLOW_ORIGIN_HEADER` value.  This can either be applied to the docker-compose.yml or to the docker-compose.override.yml based on the intended use.  We will assume the application is always considered public and add it to the docker-compose.yml

    services:
      identifier:
        ...
        environment:
          DEFAULT_ACCESS_CONTROL_ALLOW_ORIGIN_HEADER: "*"

To make the identifier pick up this change, we need to recreate the service with the new environment variable:

    > cd /path/to/your/app
    > docker-compose up -d

Next up, we need to make sure we always respond with a positive answer to the remote options calls.  The easiest way to accomplish this is to send a 200 for any OPTIONS call that hits the dispatcher.  You might need something more fancy, but most services don't actively cater for the OPTIONS call.

    # /config/dispatcher.ex
    options "*_path" do
      send_resp( conn, 200, "Option calls are accepted by default" )
    end

In order to ensure the dispatcher picks up the new route, we have to restart the dispatcher.

    > cd /path/to/your/app
    > docker-compose restart dispatcher

Done, your API can now be accessed from external sources.

### Recalculate allowed groups after login

If a service updates the access rights of the current session and does not calculate the access rights itself, it must inform the identifier to clear the `mu-auth-allowed-groups` header and refrain from setting it in the next call.

It is advised for a login system to set the correct access rights, but it's not required in most cases.  This allows the login service to be ever so slightly simpler.  A service that operates this way needs to send a `CLEAR` value in the `mu-auth-allowed-groups` as its response.

A JavaScript service could look like this:

    # app.js
    app.post('/login', function (req, res) {
      // update database state
      res
        .header( 'mu-auth-allowed-groups', 'CLEAR' )
        .send( /* body */ );
    });

This will ensure that the next request the user asks, when it hits the database, calculates the new `mu-auth-allowed-groups` value.

### Allow cache hits for new requests

The first call a user executes which may have been cached beforehand will likely not hit the cache.  In this tutorial we will fix that for an example stack.

Caches respond to requests based on the access rights attached to the session, but when a user first requests data, there are no known access rights.  The access rights are calculated when a user's request hits the database for the first time.  We must therefore supply access rights for users that don't have access rights yet.  The mu-identifier has support for defining such access rights.

The first thing we have to do is finding the access rights for users that are not logged in.  This could be some complex access right but in practice they tend to be very straight-forward.  We can find the access rights by finding the definition in mu-authorization.  For every `%GroupSpec{}` which has an access of `%AlwaysAccessible{}` we note down the name of the access right.  A common array of access rights would then be `[public, clean]`.

These group names should be converted into a valid `mu-auth-allowed-groups` header string.  More information on this can be found in the mu-authorization documentation.  For this task it suffices to state that the header string is a JSON stringified version of an array containing individual allowed groups.  Each allowed group in turn is an object which has a `name` key containing the name of the group and a `variables` key which contcains an array of specializations of the group (in our case an empty array).

We can convert the previous section to the following JSON string:

    "[{\"variables\":[],\"name\":\"public\"},{\"variables\":[],\"name\":\"clean\"}]"

This JSON string can be set in the environment of the mu-identifier.  It is common to place this in the docker-compose.yml as it is an application-wide setting that is most often shared across environments.

    # docker-compose.yml
    services:
      identifier:
        environment:
          DEFAULT_MU_AUTH_ALLOWED_GROUPS_HEADER: "[{\"variables\":[],\"name\":\"public\"},{\"variables\":[],\"name\":\"clean\"}]"

In order to set this string, we need to recreate the identifier with the new environment variables.

    > cd /path/to/your/app
    > docker-compose up -d

### Issue a JWT

Clients which prefer not to use cookies may choose a JWT.  The identifier will create and manage the JWT when it receives the right `Mu-Session-Delivery-Mode` header in the response.

To issue a JWT, the backend service sets the delivery mode in its response.  Two modes are available: `jwt-header` attaches the JWT as a `Mu-Auth-Token` response header, and `jwt-body` replaces the response body with the JWT, discarding the backend's original body.

    Mu-Session-Delivery-Mode: https://services.semantic.works/mu-identifier/session-delivery/jwt-header

The client stores the token and sends it on subsequent requests:

    Authorization: Bearer <token>

The session URI and allowed groups are encrypted inside the token and not visible to the client.  When the session state changes (e.g. allowed groups are updated), a new token is issued carrying the updated session state.

### Revoke a session or allowed groups

A session or allowed groups string can be revoked from within the running Docker container.

Revoke a session URI:

    > mu script identifier revoke-session http://mu.semte.ch/sessions/... clear_mu_auth_allowed_groups

Revoke all sessions holding a specific allowed-groups string:

    > mu script identifier revoke-allowed-groups-string '[{"name":"public","variables":[]}]' clear_mu_auth_allowed_groups

The second argument is the revocation strategy:

* `:clear_mu_auth_allowed_groups`: clears the cached allowed groups so the backend recalculates access rights on the next request.
* `:clear_mu_session_id`: additionally issues a new session URI, starting a fresh session.
* `unauthorized`: forwards the request to the backend with the `Mu-Auth-Unauthorized` header present.  Session state is frozen; see [How to recover from an unauthorized session](#how-to-recover-from-an-unauthorized-session).

An optional third argument sets how long the revocation entry persists in seconds.  When omitted, entries persist for 2x `DEFAULT_SESSION_LIFETIME_SECONDS`.  If a backend has set a session lifetime longer than `DEFAULT_SESSION_LIFETIME_SECONDS`, pass an explicit duration to ensure the revocation outlives the session:

    > mu script identifier revoke-session http://mu.semte.ch/sessions/... clear_mu_session_id 86400

Note that revocations are stored in memory and do not survive a restart of the identifier container.

### Configure session expiration

Sessions live forever by default.  The identifier supports two independent expiration policies: a maximum absolute age and an idle timeout.

**Maximum session age**

A backend service declares how long a session should remain valid by setting `Mu-Session-Valid-Until` (unix timestamp in seconds) in its response.  When `DEFAULT_SESSION_LIFETIME_SECONDS` is set, the identifier applies that as a default for sessions without an explicit expiration.

When a session exceeds its max age, `SESSION_LIFETIME_STRATEGY` is applied:

* `clear_mu_auth_allowed_groups`: clears cached access rights so the backend recalculates them on the next request.
* `clear_mu_session_id`: starts a fresh session as if it were the first connection.  The backend receives the previous session URI in `Cleared-Mu-Session-Id`.
* `unauthorized`: forwards the request to the backend with the `Mu-Auth-Unauthorized` header present.  Session state is frozen; see [How to recover from an unauthorized session](#how-to-recover-from-an-unauthorized-session).

**Idle timeout**

`SESSION_KEEPALIVE_SECONDS` sets the maximum time a session may go without a request before `SESSION_KEEPALIVE_STRATEGY` is applied.  The same strategies are available.

Note that lowering `SESSION_KEEPALIVE_SECONDS` tightens the idle window retroactively for existing sessions, since stored activity timestamps are compared against the current config value.

**Client-side expiration information**

The identifier adds `Mu-Session-Lifetime-Expires-In` and `Mu-Session-Keepalive-Expires-In` (in seconds) to responses.

### How to recover from an unauthorized session

When the `unauthorized` strategy is applied, every subsequent request from the same session receives a 401 and session state is frozen. New session data supplied by the backend, such as allowed groups or a session lifetime, is still stored, but the session remains unauthorized until all invalidation reasons have been resolved. There are two ways to recover from this state.

When there is no previous session state, for example because the cookie or JWT token could not be read, new session data is currently only stored when the backend also sends `Mu-Reinstate-Session`. Backends are currently expected to send that header for these sessions. This may change in the future.

#### Client-initiated reset

Enable `MU_ALLOW_SESSION_CLEAR_HEADER` and have the client send `Mu-Session-Clear: true` on its next request. The identifier drops all session state and issues a fresh session as if it were the client's first request.

    services:
      identifier:
        environment:
          MU_ALLOW_SESSION_CLEAR_HEADER: "true"

#### Backend-initiated reinstatement

A backend service can accept the session again by resolving whatever caused the unauthorized state and including the following header in its response:

    Mu-Reinstate-Session: true

Other session-affecting headers in the same response are processed normally. Not supplying any other will restore the state as it was before.  In order to reset the session lifetime with this method, `DEFAULT_SESSION_LIFETIME_SECONDS` must be set.

### Log the allowed groups in a running stack

A running stack should have an identifier.  In the docker-compose.yml it should be in the `identifier` service.  The `Mu-Auth-Allowed-Groups` header is received from the user's cookie (if it was calculated) and is sent back to the user.  Overrides of this kind are most often stored in the `docker-compose.override.yml` because they tend to be deployment-specific.

    # docker-compose.override.yml
    version: "3.4"
    services:
      identifier:
        image: ...
        links:
          ...
        environment:
          LOG_ALLOWED_GROUPS: "on"

After adding the environment variable, you have to pull the changes into the container

    > cd /path/to/your/app
    > docker-compose up -d


## Discussions

### What is the core function of mu-identifier

The mu-identifier is the first service through which all requests pass.  It's prime responsibility is to know which user is sending requests.  The identifier itself is not connected to the database, it can only reason on the information it receives and pass it on.

Because the identifier is the single and first place where things enter on the stack it is a good place to add logic for cleaning up responses, generically enriching requests as well as maintaining the session state.  As such, the role of the identifier is scoped by its unique position in the stack and by its limitations, more than by a strict set of rules of what it may store or how it must function.

As such the identifier currently ends up being responsible for:

  - setting the user agent
  - cleaning response headers
  - making caching easier
  - caching user authorization groups


### Can this service be replaced by another proxy like Nginx?

Theorethically this service could be replaced by another technology.  In order to keep things consistent, and to ensure we have some freedom to adapt the logic in a way we can control, using a custom proxy makes sense.  In order to have some freedom over the processing of requests a single code base makes much sense.

An example of such alterations is the caching of mu-auth-allowed-groups.  Microservices should pass this header along but it should normally not be shared with the outside world.  Because we have the mu-identifier service in place we can transparantly introduce such a feature without impacting other stacks.

### Why is this Elixir

Great question!  Elixir runs on the BEAM which is great at maintaining long running connections with little overhead.  It is also fault-tolerant, making it harder to crash the application should bugs appears.  Elixir is arguably more readable than Erlang, hence the choice.

## Reference

All settings are configured through environment variables.

### External hosts

`http://dispatcher/`: The mu-identifier forwards requests to `http://dispatcher/` add a link if a different backend needs to be accessed.

### Environment variables

* `DEFAULT_ACCESS_CONTROL_ALLOW_ORIGIN_HEADER`: value of the `Access-Control-Allow-Origin` header if none is set by the backend.
* `DEFAULT_MU_AUTH_ALLOWED_GROUPS_HEADER`: string used as default `Mu-Auth-Allowed-Groups` for sessions which don't contain these groups yet and which may use defaults (eg: `"[{\"variables\":[],\"name\":\"public\"}]"`).
* `MU_SECRET_KEY_BASE`: base string of base string of at least 64 bytes used to generate secret keys, set this on production systems to avoid overlap.
* `MU_ENCRYPTION_SALT`: a salt used with `MU_SECRET_KEY_BASE` to generate a key for encrypting/decrypting a cookie, set this on production systems so sessions survive restarts of the identifier.
* `MU_SIGNING_SALT`: a salt used with `MU_SECRET_KEY_BASE` to derive keys for signing and encrypting session data (both for cookies and JWT tokens).  Set this on production systems so sessions and tokens survive restarts of the identifier.
* `LOG_INCOMING_ALLOWED_GROUPS`: log incoming allowed groups set on the incoming request when set to "true", "yes", "1" or "on".
* `LOG_OUTGOING_ALLOWED_GROUPS`: log outgoing allowed groups set on the outgoing response when set to "true", "yes", "1" or "on".
* `LOG_ALLOWED_GROUPS`: log incoming as well as outgoing allowed groups when set to "true", "yes", "1" or "on".
* `LOG_SESSION`: log session ids, both created as well as kept when set to "true", "yes", "1" or "on".
* `SESSION_COOKIE_SECURE`: Set SECURE flag of the session cookie (see [MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Set-Cookie))
* `SESSION_COOKIE_HTTP_ONLY`: Set HTTP_ONLY flag of the session cookie (see [MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Set-Cookie)), on by default.
* `SESSION_COOKIE_SAME_SITE`: Set SAME_SITE flag of the session cookie (see [MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Set-Cookie)), "Lax" by default unless `DEFAULT_ACCESS_CONTROL_ALLOW_ORIGIN_HEADER` is "*" then "None" by default.  This means the cookie is available only on your site unless you've also set the CORS header.
* `DEFAULT_SESSION_LIFETIME_SECONDS`: default session lifetime in seconds.  Backends may set a longer or shorter lifetime per-session via `Mu-Session-Valid-Until`.
* `SESSION_LIFETIME_STRATEGY`: strategy applied when a session exceeds its max age.  Accepted values: `clear_mu_auth_allowed_groups`, `clear_mu_session_id`, `unauthorized`.  Experimental default: `clear_mu_session_id`.
* `SESSION_KEEPALIVE_SECONDS`: maximum idle time in seconds before the configured strategy fires.
* `SESSION_KEEPALIVE_STRATEGY`: strategy applied when a session exceeds its idle timeout.  Accepted values: `clear_mu_auth_allowed_groups`, `clear_mu_session_id`, `unauthorized`.  Experimental default: `clear_mu_auth_allowed_groups`.
* `INVALID_SESSION_STRATEGY`: strategy applied when a `proxy_session` cookie is present but cannot be decrypted.  Accepted values: `clear_mu_session_id`, `unauthorized`.  Defaults to `clear_mu_session_id`.  Note: `unauthorized` will not forward session headers to the backend as no session data is available.
* `INVALID_JWT_TOKEN_STRATEGY`: strategy applied when an `Authorization: Bearer` token fails to decode.  Accepted values: `clear_mu_session_id`, `unauthorized`.  Experimental default: `unauthorized`.  Note: `unauthorized` will not forward old session info to the backend as no session data is available.
* `MU_ALLOW_SESSION_CLEAR_HEADER`: when set to `true`, clients may send `Mu-Session-Clear: true` to initiate a new session as if it were their first request.  Disabled by default.
* `PROCESS_AUTHORIZATION_HEADER`: when set to `false`, the identifier ignores the `Authorization` header and forwards it to the backend unchanged.  JWT session delivery is disabled and sessions use cookies instead.  Enabled by default.
* `IDLE_TIMEOUT`: the amount of time (in ms) that idle requests will be kept open (see [`idle_timeout` in the Cowboy docs](https://ninenines.eu/docs/en/cowboy/2.5/manual/cowboy_http/))
* `OVERRIDE_VARY_HEADER`: EXPERIMENTAL When set, the [`Vary` header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Vary) is overriden with the specified variable, regardless of what the backend provides.

### Session invalidation strategies
Multiple strategies can be chosen to invalidate a session.  These can be applied in almost all places but their meaning may be a bit vague.

* `clear_mu_auth_allowed_groups`: clears cached access rights so the backend recalculates them on the next request.
* `clear_mu_session_id`: starts a fresh session as if it were the first connection.  The backend receives the previous session URI in `Cleared-Mu-Session-Id`.
* `unauthorized`: forwards the request to the backend with the `Mu-Auth-Unauthorized` header present.  Session state is frozen; see [How to recover from an unauthorized session](#how-to-recover-from-an-unauthorized-session).
* `force_clear_mu_session_id`: clears the session and removes it from previous session.  Used to ensure backendb processes can't reinstate this session.  Use as a last resort in revoke-session.
### Special headers

#### Passes `Mu-Session-Id` to backend

The identifier generates a unique URI for each Browser Agent. It passes this session identifier via the `Mu-Session-Id` to the backend. The microservices in the backend can use the value passed in the header to attach data to the user's session in the store.

#### Received `Mu-Auth-Allowed-Groups` from backend

The last received `Mu-Auth-Allowed-Groups` is considered to contain the current access rights of the user.  A backend putting `Clear` in these access rights requests the rights to be cleared, and no `Mu-Auth-Allowed-Groups` to be supplied to the backend in the subsequent request, effectively causing a recalculation of the `Mu-Auth-Allowed-Groups` by the backend.

#### Received `Cache-Control` from backend

When no `Cache-Control` header is supplied or the header contains `no-cache` the following headers are sent out:

    cache-control: no-cache
    pragma: no-cache
    expires: -1

#### Received `Mu-Session-Delivery-Mode` from backend

Controls how the identifier delivers session state to the client.  When not set, the identifier defaults to cookie-based delivery.  Accepted values are:

* `https://services.semantic.works/mu-identifier/session-delivery/cookie` or `:cookie`: use cookie-based session delivery (the default).
* `https://services.semantic.works/mu-identifier/session-delivery/jwt-header` or `:jwt-header`: issue a `Mu-Auth-Token` JWT which the client should send back as `Authorization: Bearer <token>`.
* `https://services.semantic.works/mu-identifier/session-delivery/jwt-body` or `:jwt-body`: replace the response body with the JWT; the backend's original body is discarded.

Any other value causes the identifier to return an error.  The header is not forwarded to the client.

#### Passes `Mu-Auth-Token` to client

Present in the response when the backend has requested JWT delivery mode.  Contains a signed JWT encoding the session state.  Clients should send this value as `Authorization: Bearer <token>` on subsequent requests.

#### Received `Mu-Session-Valid-Until` from backend

A unix timestamp (seconds) declaring how long the current session should remain valid.  Stored in the session and used to enforce max-age expiration.  Not forwarded to the client.

#### Passes `Mu-Session-Lifetime-Expires-In` to client

Seconds remaining until the session's max age expires.  Present in the response when a session expiration has been set.  May be negative if the session has already expired.

#### Passes `Mu-Session-Keepalive-Expires-In` to client

Seconds remaining in the idle window before the session refresh strategy fires.  Present in the response when `SESSION_KEEPALIVE_SECONDS` is configured.

#### Received `Mu-Session-Clear` from client

When `MU_ALLOW_SESSION_CLEAR_HEADER` is enabled and this header is present, the identifier clears all session state and processes the request as a first request, forwarding `Cleared-Mu-Session-Id` and `Cleared-Mu-Auth-Allowed-Groups` to the backend for audit purposes.  A reset at this specific point would reset the old `Mu-Session-Id`.

#### Passes `Cleared-Mu-Session-Id` to backend

Present in the request alongside `Cleared-Mu-Auth-Allowed-Groups` when the session was cleared by a client-initiated `Mu-Session-Clear`.  Contains the provious `Mu-Session-Id` if it was available.

#### Passes `Cleared-Mu-Auth-Allowed-Groups` to backend

Present in the request alongside `Cleared-Mu-Session-Id` when the session was cleared by a client-initiated `Mu-Session-Clear`.  Contains the cached allowed groups string if it was available.

#### Passes `Force-Cleared-Mu-Session-Id` to backend

Previous `mu-session-id` when the session was cleared by the `force_clear_mu_session_id` strategy.

#### Passes `Force-Cleared-Mu-Auth-Allowed-Groups` to backend

Previous `mu-auth-allowed-groups` when the session was cleared by the `force_clear_mu_session_id` strategy.

#### Passes `User-Cleared-Mu-Session-Id` to backend

Previous `mu-session-id` when the user requested to clear the session.

#### Passes `User-Cleared-Mu-Auth-Allowed-Groups` to backend

Previous `mu-auth-allowed-groups` when the user requested to clear the session.

#### Passes `Revoked-Mu-Session-Id` to backend

Previous `mu-session-id` when the `unauthorized` strategy is applied.  This is the `mu-session-id` which will be restored when invoking `reinstate-session`.

#### Passes `Revoked-Mu-Auth-Allowed-Groups` to backend

Previous `mu-auth-allowed-groups` when the `unauthorized` strategy is applied.  These are the `mu-auth-allowed-groups` which will be restored when invoking `reinstate-session` unless new `mu-auth-allowed-groups` are provided.

#### Passes `Mu-Auth-Unauthorized` to backend

Present in the request when the `unauthorized` strategy has fired.  The session URI and allowed groups are forwarded as `Revoked-Mu-Session-Id` and `Revoked-Mu-Auth-Allowed-Groups` so the backend has full context without risking them being treated as valid credentials.  All session state writes are frozen until the backend responds with the `Mu-Reinstate-Session` header.

#### Passes `Revoked-Mu-Session-Id` to backend

Present in the request instead of `Mu-Session-Id` when the `unauthorized` strategy has fired.  Contains the session URI for context.

#### Passes `Revoked-Mu-Auth-Allowed-Groups` to backend

Present in the request instead of `Mu-Auth-Allowed-Groups` when the `unauthorized` strategy has fired and the session has cached allowed groups.  Contains the stale groups for context.  No default groups are supplied in this case.

#### Received `Mu-Reinstate-Session` from backend

When present in the backend response, reinstates the session: removes any active revocation entry for the current session URI, resets the session expiry so it is recalculated from `DEFAULT_SESSION_MAX_AGE_SECONDS` (or from an explicit `Mu-Session-Valid-Until` in the same response), and allows all session state writes to proceed normally for this response.  The header is not forwarded to the client.


### Mounted files
#### Custom session reader and custom session writer
You can override reading and writing of the session.  This is done through a generic manipulator which runs after normal session read and one which runs after normal session write.

The exact workings of these files is considered internal and it may change through minor versions.  Double-check upgrades!  However, if patterns emerge those could be considered as an extension point.  `lib/manipulators/incoming/read_session_from_jwt.ex` and `lib/manipulators/outgoing/write_jwt_token.ex` are good reading for changing the session.

Disabling later processors is possible but the mechanics of doing so may change between versions.  Currently two are supported and they can be set for a specific request in the processor:
- `Plug.Conn.assign(frontend_connection, :skip_cookie_session_reading, true)`: will disable reading the session from a cookie.
- `Plug.Conn.assign(frontend_connection, :skip_authorization_header_processing, true)`: will disable reading the JWT token and will therefore not try to read the authorization header.  This header may still be removed during cleanup of the headers.

The reader must currently define the `Manipulators.Incoming.CustomSessionReader` module and the writer must define the `Manipulators.Outgoing.CustomSessionWriter` module.  Both must implement `@behaviour ProxyManipulator`.

Note: if you process one of the headers that the identifier would want to process too, you may want to remove that header from the request to prevent others from hooking into it.

At this point, the session information and timeout is written through =Plug.Conn.assign=, its values are:

- `:session_delivery_mode`: Where the session is stored.  Currently of `:cookie`, `:jwt_header`, or `:jwt_body`.
- `mu_session_id`: The session identifier
- `mu_auth_allowed_groups`: The allowed groups
- `session_allowed_groups_set_at`: When the allowed groups were set
- `session_lifetime_expires_at`: When the session expires
- `session_last_activity_at`: When the last activity of the session was recorded
