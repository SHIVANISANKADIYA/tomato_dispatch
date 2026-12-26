param([string]$Api = 'http://localhost:3000')
$ErrorActionPreference = 'Stop'

Write-Host 'Waiting for API health...'
$apiReady = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
  try {
    $health = Invoke-RestMethod -Method Get -Uri "$Api/health" -TimeoutSec 3
    if ($health.status -eq 'ok') { $apiReady = $true; break }
  } catch {
    Start-Sleep -Seconds 2
  }
}
if (-not $apiReady) { throw "API did not become healthy at $Api/health. Check: docker compose logs api" }

Write-Host 'Creating local test actors...'
$actors = Invoke-RestMethod -Method Post -Uri "$Api/api/eval/actors" -ContentType 'application/json' -Body (@{
  riders = 3; restaurants = 2; customers = 5; rider_capacity = 2
  near = @{ lat = 40.7128; lng = -74.0060 }
} | ConvertTo-Json -Depth 5)

$rider = $actors.riders[0]
$customer = $actors.customers[0]
$restaurant = $actors.restaurants[0]
$key = [guid]::NewGuid().ToString()
Write-Host "Creating order for test customer $($customer.id)..."
$order = Invoke-RestMethod -Method Post -Uri "$Api/api/orders" -Headers @{ 'Idempotency-Key' = $key } -ContentType 'application/json' -Body (@{
  customer_id = $customer.id
  restaurant_id = $restaurant.id
  items = @(@{ name = 'Test meal'; quantity = 1; price = 1500 })
  delivery_address = '123 Test Street'
  lat = 40.7128; lng = -74.0060; total = 1500
} | ConvertTo-Json -Depth 5)
Write-Host "Created order $($order.id). Waiting for a dispatch offer..."

$offer = $null
for ($attempt = 0; $attempt -lt 15 -and -not $offer; $attempt++) {
  Start-Sleep -Seconds 1
  $offers = Invoke-RestMethod -Method Get -Uri "$Api/api/riders/$($rider.id)/offers"
  $offer = $offers.offers | Where-Object { $_.order_id -eq $order.id } | Select-Object -First 1
}
if (-not $offer) { throw 'No offer received. Check dispatch-worker logs and rider/order locations.' }

$accepted = Invoke-RestMethod -Method Post -Uri "$Api/api/riders/$($rider.id)/offers/$($offer.offer_id)/accept"
Invoke-RestMethod -Method Post -Uri "$Api/api/riders/$($rider.id)/location" -ContentType 'application/json' -Body (@{ lat = 40.7130; lng = -74.0062; accuracy = 5 } | ConvertTo-Json)
$updated = Invoke-RestMethod -Method Post -Uri "$Api/api/orders/$($order.id)/status" -ContentType 'application/json' -Body (@{ status = 'picked_up' } | ConvertTo-Json)

Write-Host 'Smoke flow completed:'
[pscustomobject]@{ OrderId = $order.id; RiderId = $rider.id; AcceptedStatus = $accepted.order.status; CurrentStatus = $updated.status } | Format-List
Write-Host "Swagger UI: $Api/docs"

