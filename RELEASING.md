# Releasing Tele2Drive Universal

The release workflow builds desktop and CLI packages for Windows, macOS, and Linux on x64 and arm64. Prerelease tags exercise the same build and archive checks. A stable tag also requires the platform signatures and release provenance below.

## Signing setup

Set these values in the repository under **Settings → Secrets and variables → Actions**. Store certificate keys and other credentials in Actions secrets.

| Actions secret | Value |
| --- | --- |
| `APPLE_CERTIFICATE_P12_BASE64` | Base64 encoding of a Developer ID Application certificate and private key exported as a password-protected PKCS#12 file |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the PKCS#12 file |
| `APPLE_NOTARY_KEY_P8_BASE64` | Base64 encoding of the App Store Connect Team API key for notarization |
| `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER_ID` | Key and issuer IDs from App Store Connect |
| `AZURE_SIGNING_TENANT_ID`, `AZURE_SIGNING_CLIENT_ID`, `AZURE_SIGNING_CLIENT_SECRET` | Microsoft Entra application credentials. Grant the application the **Artifact Signing Certificate Profile Signer** role for the profile. |

| Actions variable | Value |
| --- | --- |
| `APPLE_SIGNING_TEAM_ID` | Apple Developer Team ID for the imported certificate |
| `WINDOWS_SIGNING_ENDPOINT` | HTTPS Artifact Signing endpoint for the profile's region |
| `WINDOWS_SIGNING_ACCOUNT`, `WINDOWS_SIGNING_PROFILE` | Artifact Signing account and **Public Trust** certificate profile names |
| `WINDOWS_SIGNING_PUBLISHER` | Exact Windows certificate publisher common name |

Create the Apple signing identity and complete Microsoft's identity verification using the publisher details you want customers to see. [Apple Developer ID](https://developer.apple.com/developer-id/) · [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/overview)

## Stable release

1. On the release candidate, verify the six builds and test installation, reinstall, mount and unmount, and backup and restore against a disposable profile. Test the same installer update path that existing users will take.
2. Set the version in `package.json` and `package-lock.json`, and update the CLI source fallback in `agent-harness/cli_anything/tele2drive/VERSION`. Update the release notes and push the matching stable tag.
3. Confirm that the workflow completes for all six targets and publishes the expected archive set. Verify the Apple Developer ID and notarization, Windows Authenticode publisher and timestamp, and SHA-256 manifest. The installer checks staged packages against the signing identities recorded in `SIGNING.json`.
4. Verify the release manifest's provenance against this repository. Download `SHA256SUMS` from the release and run `gh attestation verify SHA256SUMS --repo SupratimSircar05/Tele2Drive-Universal`.
5. Point the GitHub Pages download selector to the new tag after publication. Verify both download buttons for every operating system and architecture.
