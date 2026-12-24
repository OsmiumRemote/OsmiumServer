param(
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$')]
    [string]$ProfileName = 'production',
    [ValidateRange(1,65535)]
    [int]$Port = 49384
)

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion -lt [version]'7.4') { throw 'PowerShell 7.4 or later required' }
$directory = Join-Path $env:LOCALAPPDATA "OsmiumAdmin\$ProfileName"
$clientCert = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPem([IO.File]::ReadAllText((Join-Path $directory 'client.pem')))
$serverCert = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPem([IO.File]::ReadAllText((Join-Path $directory 'server.pem')))
$identity = Get-Item -LiteralPath "Cert:\CurrentUser\My\$($clientCert.Thumbprint)"
if (!$identity.HasPrivateKey -or $identity.GetRawCertDataString() -cne $clientCert.GetRawCertDataString()) {
    throw 'Administrator identity does not match the local certificate'
}
$policy = [Security.Cryptography.X509Certificates.X509ChainPolicy]::new()
$policy.TrustMode = [Security.Cryptography.X509Certificates.X509ChainTrustMode]::CustomRootTrust
$policy.DisableCertificateDownloads = $true
$policy.RevocationMode = [Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
[void]$policy.ApplicationPolicy.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
[void]$policy.CustomTrustStore.Add($serverCert)
$handler = [Net.Http.SocketsHttpHandler]::new()
$handler.AllowAutoRedirect = $false
$handler.UseProxy = $false
$handler.UseCookies = $false
$handler.ConnectTimeout = [TimeSpan]::FromSeconds(8)
$handler.SslOptions.EnabledSslProtocols = [Security.Authentication.SslProtocols]::Tls13
$handler.SslOptions.CertificateChainPolicy = $policy
$handler.SslOptions.ClientCertificates = [Security.Cryptography.X509Certificates.X509CertificateCollection]::new()
[void]$handler.SslOptions.ClientCertificates.Add($identity)
$client = [Net.Http.HttpClient]::new($handler)
$client.BaseAddress = [Uri]"https://127.0.0.1:$Port/"
$client.DefaultRequestHeaders.Add('Origin', $client.BaseAddress.GetLeftPart([UriPartial]::Authority))
$client.DefaultRequestHeaders.Add('X-Osmium-Admin', '1')
$client
