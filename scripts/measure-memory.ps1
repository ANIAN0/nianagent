param(
    [Parameter(Mandatory)][int]$RootProcessId,
    [ValidateRange(1, 100)][int]$Samples = 3,
    [ValidateRange(1, 60)][int]$IntervalSeconds = 5
)

$ErrorActionPreference = 'Stop'
$root = Get-Process -Id $RootProcessId
$started = $root.StartTime

for ($sample = 1; $sample -le $Samples; $sample++) {
    $processes = Get-CimInstance Win32_Process
    $children = @{}
    foreach ($process in $processes) {
        $parent = [int]$process.ParentProcessId
        if (!$children.ContainsKey($parent)) {
            $children[$parent] = [System.Collections.Generic.List[object]]::new()
        }
        $children[$parent].Add($process)
    }
    $queue = [System.Collections.Generic.Queue[object]]::new()
    $rootInfo = $processes | Where-Object ProcessId -eq $RootProcessId
    if (!$rootInfo -or (Get-Process -Id $RootProcessId).StartTime -ne $started) {
        throw 'The selected process exited. Select a new root PID.'
    }
    $queue.Enqueue($rootInfo)
    $memory = @{}
    foreach ($counter in Get-CimInstance Win32_PerfFormattedData_PerfProc_Process) {
        $memory[[int]$counter.IDProcess] = $counter.WorkingSetPrivate
    }
    $visited = [System.Collections.Generic.HashSet[int]]::new()
    [long]$totalBytes = 0
    $rows = while ($queue.Count) {
        $process = $queue.Dequeue()
        if (!$visited.Add([int]$process.ProcessId)) { continue }
        foreach ($child in $children[[int]$process.ProcessId]) {
            if ($child.CreationDate -ge $process.CreationDate -and $child.ProcessId -ne $process.ProcessId) {
                $queue.Enqueue($child)
            }
        }
        $id = [int]$process.ProcessId
        if ($memory.ContainsKey($id)) {
            $totalBytes += $memory[$id]
            [pscustomobject]@{
                PID = $id
                Parent = $process.ParentProcessId
                Process = $process.Name
                PrivateMiB = [math]::Round($memory[$id] / 1MB, 1)
            }
        }
    }
    $rows | Format-Table -AutoSize
    $sum = $totalBytes / 1MB
    'Sample {0}: {1:N1} MiB private working set' -f $sample, $sum
    if ($sample -lt $Samples) { Start-Sleep -Seconds $IntervalSeconds }
}
