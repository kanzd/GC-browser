<?php
// Download counter for the Cove website. GET returns the total; POST adds one first.
// The total is kept in downloads-count.txt, next to this file.
header('Content-Type: application/json');
header('Cache-Control: no-store');

$file = @fopen(__DIR__ . '/downloads-count.txt', 'c+');
if (!$file || !flock($file, LOCK_EX)) {
    http_response_code(500);
    exit('{"error":"The counter file could not be opened"}');
}
$total = (int) stream_get_contents($file);
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $total++;
    rewind($file);
    ftruncate($file, 0);
    fwrite($file, (string) $total);
    fflush($file);
}
flock($file, LOCK_UN);
echo json_encode(['downloads' => $total]);
