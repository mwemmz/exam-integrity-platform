# Run once on each lab computer, as Administrator:  powershell -ExecutionPolicy Bypass -File install-policies.ps1
# Writes the locked-down browser rules from chrome-policies.json into Windows, for Chrome and for Edge.
# Edit the two exam addresses in chrome-policies.json first (and VideoCaptureAllowedUrls / AudioCaptureAllowedUrls).
$ErrorActionPreference = 'Stop'
$json = Get-Content (Join-Path $PSScriptRoot 'chrome-policies.json') -Raw | ConvertFrom-Json

foreach ($root in @('HKLM:\SOFTWARE\Policies\Google\Chrome', 'HKLM:\SOFTWARE\Policies\Microsoft\Edge')) {
    if (Test-Path $root) { Remove-Item $root -Recurse -Force }
    New-Item -Path $root -Force | Out-Null
    foreach ($p in $json.PSObject.Properties) {
        $name = $p.Name; $val = $p.Value
        if ($val -is [System.Array]) {
            $key = Join-Path $root $name
            New-Item -Path $key -Force | Out-Null
            for ($i = 0; $i -lt $val.Count; $i++) {
                New-ItemProperty -Path $key -Name ($i + 1) -Value ([string]$val[$i]) -PropertyType String -Force | Out-Null
            }
        } elseif ($val -is [bool]) {
            New-ItemProperty -Path $root -Name $name -Value ([int]$val) -PropertyType DWord -Force | Out-Null
        } else {
            New-ItemProperty -Path $root -Name $name -Value ([int]$val) -PropertyType DWord -Force | Out-Null
        }
    }
}
Write-Host 'Done. Restart the browser, then open chrome://policy (or edge://policy) to check the rules are listed.'
