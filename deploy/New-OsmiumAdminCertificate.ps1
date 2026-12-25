param(
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$')]
    [string]$ProfileName = 'production'
)

$ErrorActionPreference = 'Stop'
$directory = Join-Path $env:LOCALAPPDATA "OsmiumAdmin\$ProfileName"
$file = Join-Path $directory 'client.pem'
$subject = "CN=OsmiumAdmin-$ProfileName"
$matching = @(Get-ChildItem -LiteralPath Cert:\CurrentUser\My | Where-Object Subject -eq $subject)
if ($matching.Count -gt 1) { throw 'Ambiguous administrator certificates' }
if (!$matching.Count) {
    if (Test-Path -LiteralPath $file) { throw 'Administrator private key is missing. Use a new profile to rotate the certificate.' }
    $options = @{
        Type = 'Custom'
        Subject = $subject
        FriendlyName = "Osmium Admin - $ProfileName"
        Provider = 'Microsoft Software Key Storage Provider'
        CertStoreLocation = 'Cert:\CurrentUser\My'
        KeyAlgorithm = 'RSA'
        KeyLength = 3072
        HashAlgorithm = 'SHA256'
        KeyExportPolicy = 'NonExportable'
        KeyUsage = 'DigitalSignature'
        TextExtension = @('2.5.29.37={text}1.3.6.1.5.5.7.3.2', '2.5.29.19={critical}{text}ca=0')
        NotBefore = [DateTime]::UtcNow.AddMinutes(-5)
        NotAfter = [DateTime]::new(9999, 12, 30, 0, 0, 0, [DateTimeKind]::Utc)
    }
    $certificate = New-SelfSignedCertificate @options
} else {
    $certificate = $matching[0]
}
if (!$certificate.HasPrivateKey) { throw 'Administrator private key unavailable' }
$key = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($certificate)
try {
    if ($key -isnot [Security.Cryptography.RSACng] -or $key.Key.ExportPolicy -ne 0) {
        throw 'Administrator key must be non-exportable'
    }
} finally {
    if ($key) { $key.Dispose() }
}
[void][IO.Directory]::CreateDirectory($directory)
$data = [Convert]::ToBase64String($certificate.RawData, [Base64FormattingOptions]::InsertLineBreaks)
$pem = @('-----BEGIN CERTIFICATE-----', $data, '-----END CERTIFICATE-----', '') -join [Environment]::NewLine
if (Test-Path -LiteralPath $file) {
    if ([IO.File]::ReadAllText($file).Trim() -cne $pem.Trim()) { throw 'Administrator public certificate mismatch' }
} else {
    [IO.File]::WriteAllText($file, $pem, [Text.Encoding]::ASCII)
}
[PSCustomObject]@{ PublicCertificate = $file; Store = "Cert:\CurrentUser\My\$($certificate.Thumbprint)"; NotAfter = $certificate.NotAfter }
