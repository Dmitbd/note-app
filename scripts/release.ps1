#Requires -Version 7.4
[CmdletBinding()]
param([string]$Apk, [switch]$PrepareOnly)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$repo = 'Dmitbd/note-app'
# Public SHA-256 fingerprint of the original Android release certificate.
$signer = '6f17b0b92f42ff9b9ce2eedc3e8a8745bda3cd213ed2e6e5f258ff7de66c1222'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$env:GH_PROMPT_DISABLED = '1'
$verify = Join-Path $PSScriptRoot 'verify-apk.ps1'
$settings = (Get-Content app.json -Raw | ConvertFrom-Json).expo
$version = $settings.version
$tag = "v$version"
node scripts/version.mjs check $tag
if ((git remote get-url origin) -notmatch '^(https://github\.com/|git@github\.com:)Dmitbd/note-app(\.git)?$') {
  throw 'Check repository origin before publishing'
}
if ((git branch --show-current) -ne 'main' -or (git status --porcelain)) {
  throw 'Run this command on a clean main branch'
}
if (!$Apk -and (!$env:NOTES_KEY -or !$env:NOTES_PASSWORD -or !(Test-Path -LiteralPath $env:NOTES_KEY -PathType Leaf))) {
  throw 'Set the release signing environment or supply a previously signed APK'
}
if (!$env:ANDROID_HOME) { throw 'Set ANDROID_HOME' }
$commit = git rev-parse HEAD
git fetch origin main --tags
if ($commit -ne (git rev-parse FETCH_HEAD)) { throw 'Push or update main first' }
$published = @(gh release list -R $repo --limit 100 --json tagName,isDraft,isLatest | ConvertFrom-Json)
if ($tag -in $published.tagName) { throw "Release $tag already exists, check Releases and drafts" }
$latest = $published | Where-Object isLatest | Select-Object -First 1
if ($latest) {
  $old = (git show "$($latest.tagName):app.json" | Out-String | ConvertFrom-Json).expo
  if ([version]$version -le [version]$old.version -or $settings.android.versionCode -le $old.android.versionCode) {
    throw 'Version and Android versionCode must both increase'
  }
}

$dest = Join-Path $root "dist/$tag"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$release = Join-Path $dest 'Notes-release.apk'
if ($Apk) {
  $source = (Resolve-Path -LiteralPath $Apk).Path
  & $verify -Apk $source -ExpectedSigner $signer
  if ($source -ne $release) { [IO.File]::Copy($source, $release, $true) }
}

# The tag always points to the exact commit whose checks and build we await.
if (git tag --list $tag) {
  if ((git rev-list -n 1 $tag) -ne $commit) { throw 'The tag already points to another commit' }
} else {
  git tag -a $tag -m "Заметки $version"
}
git push origin "refs/tags/$tag"
$deadline = (Get-Date).AddMinutes(3)
do {
  $runs = gh run list -R $repo -w android.yml --commit $commit --limit 20 --json databaseId,headBranch,headSha,event,status,conclusion,url | ConvertFrom-Json
  $run = $runs | Where-Object { $_.headBranch -eq $tag -and $_.headSha -eq $commit -and $_.event -in 'push','workflow_dispatch' } | Select-Object -First 1
  if (!$run) { Start-Sleep 5 }
} until ($run -or (Get-Date) -ge $deadline)
if (!$run) { throw 'No tag workflow found. Run Android on this tag from Actions and retry.' }
Write-Host $run.url
if ($run.status -ne 'completed') {
  gh run watch $run.databaseId -R $repo --exit-status --interval 20 --compact
}
$checked = gh run view $run.databaseId -R $repo --json headBranch,headSha,conclusion | ConvertFrom-Json
if ($checked.headBranch -ne $tag -or $checked.headSha -ne $commit -or $checked.conclusion -ne 'success') {
  throw 'The version build is not successful for this commit and tag. Inspect Actions before retrying.'
}

if (!$Apk) {
  $staging = Join-Path $dest ([guid]::NewGuid().ToString('N'))
  gh run download $run.databaseId -R $repo --name "unsigned-android-$commit" --dir $staging
  $unsigned = Join-Path $staging 'app-release-unsigned.apk'
  & $verify -Apk $unsigned -Unsigned
  $tool = if ($IsWindows) { 'apksigner.bat' } else { 'apksigner' }
  $apksigner = Join-Path $env:ANDROID_HOME "build-tools/37.0.0/$tool"
  $candidate = Join-Path $staging 'signed.apk'
  & $apksigner sign --ks $env:NOTES_KEY --ks-key-alias notes --ks-pass env:NOTES_PASSWORD --key-pass env:NOTES_PASSWORD --out $candidate $unsigned
  & $verify -Apk $candidate -ExpectedSigner $signer
  [IO.File]::Copy($candidate, $release, $true)
}

& $verify -Apk $release -ExpectedSigner $signer
$hash = (Get-FileHash -LiteralPath $release -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  Notes-release.apk" | Set-Content -LiteralPath "$release.sha256" -Encoding ascii
$notes = Join-Path $dest 'release.md'
$body = node scripts/version.mjs notes
@(
  "[**Скачать APK для Android**](https://github.com/$repo/releases/download/$tag/Notes-release.apk)"
  ''
  "Android 11+ · ARM64 и x86_64 · versionCode $($settings.android.versionCode)"
  ''
  $body
  ''
  "**SHA-256**"
  ''
  "    $hash"
) | Set-Content -LiteralPath $notes -Encoding utf8NoBOM
if ($PrepareOnly) { Write-Output $release; return }
if ((git rev-parse HEAD) -ne $commit -or (git status --porcelain)) { throw 'Working tree changed during release' }
gh release create $tag -R $repo --verify-tag --latest --title "Заметки $version" --notes-file $notes $release "$release.sha256"
