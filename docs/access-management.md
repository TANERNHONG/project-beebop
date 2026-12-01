# Beebop two-factor authentication and user access management

**Draft for the ST Marine pilot**

Keycloak owns sign-in, factor enrollment, and identity administration. Beebop uses the signed-in identity and realm roles to authorise recording, export, and audit actions. Settings gives each user access to their account, appearance, sign-in methods, and sessions. It also shows the Beebop permission matrix and gives application admins a shortcut to Keycloak administration.

## Two-factor authentication

| Area | Pilot requirement |
| --- | --- |
| Sign-in | Use Keycloak over HTTPS with OpenID Connect, authorisation code and PKCE. The Beebop API verifies signature, issuer, audience, expiry, application client, role, and the required authentication context on protected requests. |
| Enrollment | A provisioned user signs in with their named account and enrolls a time-based one-time password (TOTP) authenticator on first sign-in. Keycloak presents the QR code and verifies enrollment. Beebop receives the authentication outcome. |
| Returning users | Require the configured two-factor context at sign-in. The current realm uses a 5-minute access token, a 30-minute idle timeout, and an 8-hour maximum session. Confirm these limits with the ST Marine identity owner before the pilot. |
| Self-service | From Settings → Security, users can open Keycloak to manage sign-in methods, see devices, and end their own sessions. |
| Recovery | A delegated identity administrator verifies the user's identity through the approved support process, invalidates the lost credential, ends active sessions, and requires TOTP enrollment at the next sign-in. Record the ticket and operator in the support and audit trail. |
| Stronger factors | Confirm whether ST Marine requires WebAuthn security keys or passkeys for admins. Test the approved on-premises browser, device, and hostname before enabling a new factor. |

The existing realm and API require authentication context level 2 for Beebop. [Keycloak account console and administration guide](https://www.keycloak.org/docs/26.8.0/server_admin/#account-console)

## User access management

Use named accounts and grant the lowest Beebop role that fits the approved request. The person approving access records the role, reason, and expiry where applicable. A delegated identity administrator applies the change in Keycloak. Corporate directory or SSO federation is a pilot design decision for the ST Marine identity owner.

| Permission | Viewer | Reviewer | Admin |
| --- | --- | --- | --- |
| View and play recordings, read transcripts and history, download transcript exports | Yes | Yes | Yes |
| Upload recordings, correct transcripts and speakers, and mark reviews complete | — | Yes | Yes |
| Export training manifests | — | Yes | Yes |
| Read the Beebop audit log | — | — | Yes |

Keycloak identity administration needs separate delegated permissions. Provision users, update role assignments, disable accounts, and reset factors through the Keycloak console. Settings shows Beebop roles from the validated session and has no role-switching control.

1. **Join.** Verify the user's identity and the sponsor's approval. Create or federate the account, assign the approved role, and require enrollment.
2. **Change role.** Record the approval and remove superseded roles. End active sessions so the user signs in again with current permissions.
3. **Remove access.** Disable the account, remove role assignments, and end Keycloak sessions. The API validates signed tokens locally, so an issued access token can remain usable until expiry. Add and test a server-side revocation check if ST Marine requires immediate cut-off.
4. **Review access.** Assign an owner and cadence for reviewing active users, temporary grants, and privileged roles. Review Keycloak sign-in, factor, and identity administration events alongside Beebop activity such as edits and exports.

[Keycloak session management and revocation](https://www.keycloak.org/docs/26.8.0/server_admin/#_user-sessions)

## Pilot acceptance

- A new viewer enrolls TOTP and can play and export a transcript. The API rejects editing, training exports, and audit access for that account.
- A reviewer can correct and export training data. The API rejects audit access for that account.
- An application admin can read the Beebop audit log. A delegated identity admin can provision and recover users in Keycloak using independently granted privileges.
- A token below the configured authentication context is rejected. Test expired sessions, lost-factor recovery, role changes, and the time from account disablement to loss of API access.
- Confirm with ST Marine who approves access, operates recovery, owns audit review, and approves the export permissions displayed above.
