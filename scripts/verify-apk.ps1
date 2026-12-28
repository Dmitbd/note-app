#Requires -Version 7.3
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Apk,
  [switch]$Unsigned,
  [string]$ExpectedSigner
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$pin = $PSBoundParameters.ContainsKey('ExpectedSigner')
if ($pin) {
  $ExpectedSigner = $ExpectedSigner -replace '[:\s]', ''
  if ($Unsigned -or $ExpectedSigner -notmatch '^[a-f0-9]{64}$') {
    throw 'ExpectedSigner requires a signed APK and a SHA-256 certificate fingerprint'
  }
}

$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { $env:ANDROID_SDK_ROOT }
if (!$sdk) { throw 'Set ANDROID_HOME or ANDROID_SDK_ROOT' }
$tools = Join-Path $sdk 'build-tools/37.0.0'
$signer = Join-Path $tools $(if ($IsWindows) { 'apksigner.bat' } else { 'apksigner' })
$align = Join-Path $tools $(if ($IsWindows) { 'zipalign.exe' } else { 'zipalign' })
$aapt = Join-Path $tools $(if ($IsWindows) { 'aapt.exe' } else { 'aapt' })
$config = (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../app.json') -Raw | ConvertFrom-Json).expo
$appId = $config.android.package
$code = $config.android.versionCode
$version = $config.version
if (!$appId -or !$code -or !$version) { throw 'Incomplete Android version in app.json' }
$path = (Resolve-Path -LiteralPath $Apk).Path

# A failed verification alone does not distinguish an unsigned APK from a damaged signed one.
function Assert-NoApkSigningBlock([string]$File) {
  $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($File))
  try {
    $stream = $reader.BaseStream
    $length = [int][Math]::Min(65557L, $stream.Length)
    $stream.Position = $stream.Length - $length
    $tail = $reader.ReadBytes($length)
    for ($i = $length - 22; $i -ge 0; $i--) {
      if ([BitConverter]::ToUInt32($tail, $i) -eq 0x06054b50 -and
          $i + 22 + [BitConverter]::ToUInt16($tail, $i + 20) -eq $length) { break }
    }
    if ($i -lt 0) { throw 'Missing ZIP end record' }
    $offset = [long][BitConverter]::ToUInt32($tail, $i + 16)
    $size = [long][BitConverter]::ToUInt32($tail, $i + 12)
    if ($offset -lt 16 -or $offset + $size -ne $stream.Length - $length + $i) {
      throw 'Invalid or unsupported APK central directory'
    }
    $stream.Position = $offset - 16
    if ([Text.Encoding]::ASCII.GetString($reader.ReadBytes(16)) -ceq 'APK Sig Block 42') {
      throw 'APK signing block present in unsigned input'
    }
  } finally { $reader.Dispose() }
}

$verification = (& $signer verify --verbose --print-certs $path 2>&1) -join [Environment]::NewLine
$status = $LASTEXITCODE
if ($Unsigned) {
  if ($status -ne 1 -or $verification -notmatch 'DOES NOT VERIFY') {
    throw 'Expected an unsigned APK'
  }
  Assert-NoApkSigningBlock $path
} else {
  if ($status -ne 0 -or $verification -notmatch 'Verified using v[23].*: true' -or
      $verification -notmatch '(?m)^Number of signers: 1\s*$' -or
      $verification -match 'certificate DN:.*CN\s*=\s*Android Debug') {
    throw 'Release signature verification failed'
  }
  $fingerprints = @([regex]::Matches($verification, '(?i)certificate SHA-256 digest:\s*([a-f0-9]{64})\b') |
    ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
  if ($fingerprints.Count -ne 1 -or ($pin -and $fingerprints[0] -ne $ExpectedSigner)) {
    throw 'Unexpected release signer'
  }
}

& $align -c -P 16 4 $path *> $null
if ($LASTEXITCODE) { throw 'APK alignment failed' }
$badging = @(& $aapt dump badging $path 2>&1)
if ($LASTEXITCODE) { throw 'APK metadata inspection failed' }
$manifest = (& $aapt dump xmltree $path AndroidManifest.xml 2>&1) -join [Environment]::NewLine
if ($LASTEXITCODE) { throw 'Manifest inspection failed' }
$identity = "package: name='$appId' versionCode='$code' versionName='$version'"
$packages = @($badging -cmatch '^package:')
if ($packages.Count -ne 1 -or !$packages[0].StartsWith($identity, [StringComparison]::Ordinal)) {
  throw 'Unexpected package or version'
}
if ($badging -notcontains "sdkVersion:'30'" -or $badging -notcontains "targetSdkVersion:'36'") {
  throw 'Review Android compatibility'
}
if ($badging -notcontains "native-code: 'arm64-v8a' 'x86_64'") { throw 'Unexpected ABI set' }
if ($badging -match '^application-debuggable' -or $manifest -match 'android:(debuggable|testOnly)\(.+0xffffffff') {
  throw 'Debug or test build'
}
foreach ($attr in 'allowBackup','fullBackupContent','usesCleartextTraffic') {
  if ($manifest -notmatch "android:$attr\(.+0x0\b") { throw "Expected $attr to be disabled" }
}
$permissions = @($badging -match '^uses-(implied-)?permission')
if ($permissions.Count -ne 1 -or $permissions[0].Trim() -cne "uses-permission: name='$appId.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'") {
  throw 'Unexpected Android permissions'
}

$archive = [IO.Compression.ZipFile]::OpenRead($path)
try {
  $names = $archive.Entries.FullName
  if ($Unsigned -and $names -match '^META-INF/(?:[^/]+\.(?:SF|RSA|DSA|EC)|SIG-[^/]+)$') {
    throw 'JAR signature found in unsigned input'
  }
  if ($names -match '\.(keystore|jks|p12|pfx|dpapi|key|pem)$|qa(?:73)?-(?:store|result)\.txt') {
    throw 'Unexpected private or QA data in APK'
  }
  $required = @('classes.dex', 'resources.arsc', 'assets/index.android.bundle')
  foreach ($abi in 'arm64-v8a','x86_64') {
    $required += "lib/$abi/libreactnative.so", "lib/$abi/libhermesvm.so"
  }
  foreach ($name in $required) {
    if ($archive.GetEntry($name).Length -le 0) { throw "Missing or empty $name" }
  }
  $bundle = [IO.StreamReader]::new($archive.GetEntry('assets/index.android.bundle').Open(), [Text.Encoding]::ASCII)
  try {
    if ($bundle.ReadToEnd() -match 'qa-store\.txt|qa-result\.txt|QA controlled|qa_control|qa_abort|draft-full|qa73-result\.txt') {
      throw 'Unexpected QA code in release bundle'
    }
  } finally { $bundle.Dispose() }
} finally { $archive.Dispose() }

"Size: $((Get-Item -LiteralPath $path).Length) bytes"
"SHA-256: $((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant())"
