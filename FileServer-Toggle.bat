@echo off
setlocal
title FileServer Control

:: Self-elevate to Administrator (required to start/stop IIS sites and AppPools)
net session >nul 2>&1
if %errorlevel% neq 0 (
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)

:: Extract embedded PowerShell GUI to %TEMP% and run with -File (avoids cmd quoting issues)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$m='###PS_GUI_'+'START###'; $c=(Get-Content -Raw -LiteralPath '%~f0') -split $m,2 | Select-Object -Last 1; Set-Content -LiteralPath '%TEMP%\FileServer-Toggle-UI.ps1' -Value $c -Encoding UTF8"
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%TEMP%\FileServer-Toggle-UI.ps1"
exit /b

###PS_GUI_START###
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$siteName = "FileServer"
$appcmd = Join-Path $env:WINDIR "System32\inetsrv\appcmd.exe"

function Get-ActualAppPool {
    $pool = (& $appcmd list app "$siteName/" /text:applicationPool 2>$null | Select-Object -First 1)
    if ([string]::IsNullOrWhiteSpace($pool)) { return $siteName }
    return $pool.Trim()
}

function Get-IisState {
    if (-not (Test-Path $appcmd)) {
        return @{ Status = "NO_IIS"; Site = "Missing"; Pool = "Missing" }
    }

    $poolName = Get-ActualAppPool
    $siteOut = (& $appcmd list site $siteName 2>&1) -join " "
    $poolOut = (& $appcmd list apppool $poolName 2>&1) -join " "

    $siteState = if ($siteOut -match 'state:(\w+)') { $matches[1] } else { "Unknown" }
    $poolState = if ($poolOut -match 'state:(\w+)') { $matches[1] } else { "Unknown" }

    if ($siteState -eq "Started" -and $poolState -eq "Started") {
        return @{ Status = "ON"; Site = $siteState; Pool = $poolState; PoolName = $poolName }
    }
    elseif ($siteState -eq "Stopped" -and $poolState -eq "Stopped") {
        return @{ Status = "OFF"; Site = $siteState; Pool = $poolState; PoolName = $poolName }
    }
    else {
        return @{ Status = "PARTIAL"; Site = $siteState; Pool = $poolState; PoolName = $poolName }
    }
}

function Set-IisState([bool]$turnOn) {
    if (-not (Test-Path $appcmd)) { return }
    $poolName = Get-ActualAppPool
    if ($turnOn) {
        if ($poolName) { & $appcmd start apppool $poolName 2>$null | Out-Null }
        & $appcmd start site $siteName | Out-Null
    }
    else {
        & $appcmd stop site $siteName | Out-Null
        if ($poolName -and $poolName -ne "DefaultAppPool") {
            & $appcmd stop apppool $poolName 2>$null | Out-Null
        }
    }
}

[System.Windows.Forms.Application]::EnableVisualStyles()

$form = New-Object System.Windows.Forms.Form
$form.Text = "FileServer Control"
$form.Size = New-Object System.Drawing.Size(340, 235)
$form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedSingle
$form.MaximizeBox = $false
$form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$form.BackColor = [System.Drawing.Color]::FromArgb(11, 16, 30)
$form.ForeColor = [System.Drawing.Color]::FromArgb(248, 250, 252)
$form.Font = New-Object System.Drawing.Font("Segoe UI", 10)

$titleLabel = New-Object System.Windows.Forms.Label
$titleLabel.Text = "TASOG FileServer (IIS)"
$titleLabel.Font = New-Object System.Drawing.Font("Segoe UI Semibold", 12)
$titleLabel.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$titleLabel.Location = New-Object System.Drawing.Point(15, 14)
$titleLabel.Size = New-Object System.Drawing.Size(295, 26)
$form.Controls.Add($titleLabel)

$script:currentState = "OFF"
$script:isHovering = $false
$script:isBusy = $false

# Custom-painted circular power button icon (green when running, red when stopped)
$powerPanel = New-Object System.Windows.Forms.Panel
$powerPanel.Location = New-Object System.Drawing.Point(118, 50)
$powerPanel.Size = New-Object System.Drawing.Size(88, 88)
$powerPanel.Cursor = [System.Windows.Forms.Cursors]::Hand

$powerPanel.Add_MouseEnter({ $script:isHovering = $true; $powerPanel.Invalidate() })
$powerPanel.Add_MouseLeave({ $script:isHovering = $false; $powerPanel.Invalidate() })

$powerPanel.Add_Paint({
    param($s, $e)
    $g = $e.Graphics
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

    if ($script:currentState -eq "ON") {
        # Site is running -> red button to turn OFF
        $baseColor = if ($script:isHovering) { [System.Drawing.Color]::FromArgb(248, 113, 113) } else { [System.Drawing.Color]::FromArgb(239, 68, 68) }
        $glowAlpha = if ($script:isHovering) { 95 } else { 65 }
    }
    elseif ($script:currentState -eq "OFF") {
        # Site is stopped -> green button to turn ON
        $baseColor = if ($script:isHovering) { [System.Drawing.Color]::FromArgb(74, 222, 128) } else { [System.Drawing.Color]::FromArgb(34, 197, 94) }
        $glowAlpha = if ($script:isHovering) { 95 } else { 65 }
    }
    elseif ($script:currentState -eq "PARTIAL") {
        $baseColor = [System.Drawing.Color]::FromArgb(245, 158, 11)
        $glowAlpha = 65
    }
    else {
        $baseColor = [System.Drawing.Color]::FromArgb(100, 116, 139)
        $glowAlpha = 40
    }

    # Soft outer glow ring
    $glowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($glowAlpha, $baseColor.R, $baseColor.G, $baseColor.B))
    $g.FillEllipse($glowBrush, 4, 4, 80, 80)
    $glowBrush.Dispose()

    # Main button circle
    $mainBrush = New-Object System.Drawing.SolidBrush($baseColor)
    $g.FillEllipse($mainBrush, 11, 11, 66, 66)
    $mainBrush.Dispose()

    # Glassy top highlight
    $hlBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(75, 255, 255, 255))
    $g.FillEllipse($hlBrush, 20, 15, 48, 22)
    $hlBrush.Dispose()

    # Crisp inner border
    $ringPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(180, 255, 255, 255), 2.0)
    $g.DrawEllipse($ringPen, 11, 11, 66, 66)
    $ringPen.Dispose()

    # White power symbol
    $pwrPen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, 4.2)
    $pwrPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pwrPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $g.DrawArc($pwrPen, 29, 30, 30, 30, -55, 290)
    $g.DrawLine($pwrPen, 44, 24, 44, 41)
    $pwrPen.Dispose()
})
$form.Controls.Add($powerPanel)

$statusLabel = New-Object System.Windows.Forms.Label
$statusLabel.Text = "Checking status..."
$statusLabel.Font = New-Object System.Drawing.Font("Segoe UI Semibold", 10.5)
$statusLabel.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$statusLabel.Location = New-Object System.Drawing.Point(15, 146)
$statusLabel.Size = New-Object System.Drawing.Size(295, 24)
$form.Controls.Add($statusLabel)

$subLabel = New-Object System.Windows.Forms.Label
$subLabel.Text = "Click the power button to start or stop"
$subLabel.Font = New-Object System.Drawing.Font("Segoe UI", 8.5)
$subLabel.ForeColor = [System.Drawing.Color]::FromArgb(148, 163, 184)
$subLabel.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
$subLabel.Location = New-Object System.Drawing.Point(15, 172)
$subLabel.Size = New-Object System.Drawing.Size(295, 20)
$form.Controls.Add($subLabel)

function Update-UI {
    $info = Get-IisState
    $script:currentState = $info.Status

    switch ($info.Status) {
        "ON" {
            $statusLabel.Text = "ACTIVE  (Click to Stop)"
            $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(134, 239, 172)
            $subLabel.Text = "Site: $($info.Site)  |  AppPool: $($info.Pool)"
        }
        "OFF" {
            $statusLabel.Text = "STOPPED  (Click to Start)"
            $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(252, 165, 165)
            $subLabel.Text = "Site: $($info.Site)  |  AppPool: $($info.Pool)"
        }
        "NO_IIS" {
            $statusLabel.Text = "IIS appcmd.exe not found"
            $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(252, 165, 165)
            $subLabel.Text = "IIS is not installed or unavailable"
        }
        default {
            $statusLabel.Text = "PARTIAL  (Click to Start Both)"
            $statusLabel.ForeColor = [System.Drawing.Color]::FromArgb(253, 224, 71)
            $subLabel.Text = "Site: $($info.Site)  |  AppPool: $($info.Pool)"
        }
    }
    $powerPanel.Invalidate()
}

$powerPanel.Add_Click({
    if ($script:isBusy -or $script:currentState -eq "NO_IIS") { return }
    $script:isBusy = $true
    $turnOn = ($script:currentState -ne "ON")
    $statusLabel.Text = if ($turnOn) { "Starting..." } else { "Stopping..." }
    $form.Refresh()
    Set-IisState $turnOn
    Start-Sleep -Milliseconds 400
    $script:isBusy = $false
    Update-UI
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 3000
$timer.Add_Tick({ if (-not $script:isBusy) { Update-UI } })
$timer.Start()

$form.Add_Shown({ Update-UI })
$form.Add_FormClosed({ $timer.Stop(); $timer.Dispose() })

[void]$form.ShowDialog()
