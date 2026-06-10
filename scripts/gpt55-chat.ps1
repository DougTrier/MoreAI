<#
Development utility for manual OpenAI Responses API experiments.
Not part of the More AI build, runtime, or CI pipeline.
Reads credentials only from $env:OPENAI_API_KEY.
#>

param(
  [string]$Model = "gpt-5.5",
  [string]$Once = "",
  [switch]$NoHistory
)

$ErrorActionPreference = "Stop"

function Get-OpenAIText {
  param([Parameter(Mandatory = $true)]$Response)

  if ($Response.PSObject.Properties.Name -contains "output_text" -and $Response.output_text) {
    return [string]$Response.output_text
  }

  $parts = New-Object System.Collections.Generic.List[string]

  if ($Response.PSObject.Properties.Name -contains "output" -and $Response.output) {
    foreach ($item in $Response.output) {
      if ($item.PSObject.Properties.Name -contains "content" -and $item.content) {
        foreach ($content in $item.content) {
          if ($content.PSObject.Properties.Name -contains "text" -and $content.text) {
            $parts.Add([string]$content.text)
          }
        }
      }
    }
  }

  if ($parts.Count -gt 0) {
    return ($parts -join "`n")
  }

  return ""
}

function Invoke-Gpt55 {
  param(
    [Parameter(Mandatory = $true)][string]$Prompt,
    [System.Collections.ArrayList]$Messages
  )

  if ([string]::IsNullOrWhiteSpace($env:OPENAI_API_KEY)) {
    throw "OPENAI_API_KEY is not set in this terminal. Run: `$env:OPENAI_API_KEY = `"sk-...`""
  }

  if ($NoHistory) {
    $inputPayload = $Prompt
  } else {
    [void]$Messages.Add(@{
      role = "user"
      content = $Prompt
    })
    $inputPayload = $Messages
  }

  $body = @{
    model = $Model
    input = $inputPayload
  } | ConvertTo-Json -Depth 30

  $response = Invoke-RestMethod `
    -Uri "https://api.openai.com/v1/responses" `
    -Method Post `
    -Headers @{ Authorization = "Bearer $env:OPENAI_API_KEY" } `
    -ContentType "application/json" `
    -Body $body

  $text = Get-OpenAIText -Response $response

  if ([string]::IsNullOrWhiteSpace($text)) {
    Write-Host "No assistant text was found. Full response follows:" -ForegroundColor Yellow
    $response | ConvertTo-Json -Depth 30
    return
  }

  if (-not $NoHistory) {
    [void]$Messages.Add(@{
      role = "assistant"
      content = $text
    })
  }

  Write-Host ""
  Write-Host $text
  Write-Host ""
}

$messages = [System.Collections.ArrayList]::new()

if (-not [string]::IsNullOrWhiteSpace($Once)) {
  Invoke-Gpt55 -Prompt $Once -Messages $messages
  exit 0
}

Write-Host "GPT-5.5 terminal chat. Type 'exit' to quit." -ForegroundColor Cyan
Write-Host "Tip: this is chat only. For repo edits, use Cursor Agent with GPT-5.5 selected." -ForegroundColor DarkGray

while ($true) {
  $prompt = Read-Host $Model
  if ($prompt -in @("exit", "quit", ":q")) {
    break
  }
  if ([string]::IsNullOrWhiteSpace($prompt)) {
    continue
  }

  try {
    Invoke-Gpt55 -Prompt $prompt -Messages $messages
  } catch {
    Write-Host ""
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ""
  }
}
