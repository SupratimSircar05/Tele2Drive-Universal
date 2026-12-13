param(
    [Parameter(Mandatory = $true)][string]$Artifact,
    [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'
$publisher = $env:WINDOWS_SIGNING_PUBLISHER
if ([string]::IsNullOrWhiteSpace($publisher)) { throw 'Windows signing publisher is missing.' }
$file = (Resolve-Path -LiteralPath $Artifact).Path

if (-not $VerifyOnly) {
    foreach ($name in 'AZURE_TENANT_ID', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET',
             'WINDOWS_SIGNING_ENDPOINT', 'WINDOWS_SIGNING_ACCOUNT', 'WINDOWS_SIGNING_PROFILE') {
        if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))) {
            throw "Required Windows signing configuration is missing: $name"
        }
    }
    $uri = [uri]$env:WINDOWS_SIGNING_ENDPOINT
    if ($uri.Scheme -ne 'https' -or $uri.DnsSafeHost -notmatch '^[a-z0-9-]+\.codesigning\.azure\.net$') {
        throw 'Use an HTTPS Azure Artifact Signing account endpoint.'
    }
    Import-Module ArtifactSigning -RequiredVersion 0.1.22
    $options = @{
        Endpoint = $env:WINDOWS_SIGNING_ENDPOINT
        CodeSigningAccountName = $env:WINDOWS_SIGNING_ACCOUNT
        CertificateProfileName = $env:WINDOWS_SIGNING_PROFILE
        Files = $file
        FileDigest = 'SHA256'
        TimestampRfc3161 = 'http://timestamp.acs.microsoft.com'
        TimestampDigest = 'SHA256'
        ExcludeWorkloadIdentityCredential = $true
        ExcludeManagedIdentityCredential = $true
        ExcludeSharedTokenCacheCredential = $true
        ExcludeVisualStudioCredential = $true
        ExcludeVisualStudioCodeCredential = $true
        ExcludeAzureCliCredential = $true
        ExcludeAzurePowerShellCredential = $true
        ExcludeAzureDeveloperCliCredential = $true
        ExcludeInteractiveBrowserCredential = $true
    }
    Invoke-ArtifactSigning @options
}

$signature = Get-AuthenticodeSignature -LiteralPath $file
if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or
    $null -eq $signature.TimeStamperCertificate) {
    throw "Expected a trusted, timestamped Windows signature for $file. Status: $($signature.Status)"
}
$actual = $signature.SignerCertificate.GetNameInfo(
    [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false
)
if ($actual -cne $publisher) { throw "Unexpected Windows signing publisher for $file." }
Write-Host "Verified the timestamped Authenticode signature for $file"
