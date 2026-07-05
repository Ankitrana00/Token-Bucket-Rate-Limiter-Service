const clientKey = 'loadtest-client-' + Date.now();
const url = 'http://localhost:3000/check';

async function sendRequest() {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ client_key: clientKey }),
    });

    const body = await response.json();
    const limit = response.headers.get('X-RateLimit-Limit');
    const remaining = response.headers.get('X-RateLimit-Remaining');
    const reset = response.headers.get('X-RateLimit-Reset');

    return {
      status: response.status,
      allowed: body.allowed,
      limit,
      remaining,
      reset,
    };
  } catch (error) {
    return { error: error.message };
  }
}

async function runTest() {
  console.log(`Starting load test for client key: ${clientKey}\n`);
  console.log('Firing 20 rapid concurrent POST requests...');

  const requests = Array.from({ length: 20 }, () => sendRequest());
  const results = await Promise.all(requests);

  let allowedCount = 0;
  let deniedCount = 0;
  let errorCount = 0;

  results.forEach((res, index) => {
    if (res.error) {
      errorCount++;
      console.log(`Request #${index + 1}: Error - ${res.error}`);
    } else if (res.status === 200) {
      allowedCount++;
      console.log(`Request #${index + 1}: ALLOWED (Status: 200, Remaining: ${res.remaining}, Reset: ${res.reset}s)`);
    } else if (res.status === 429) {
      deniedCount++;
      console.log(`Request #${index + 1}: DENIED (Status: 429, Remaining: ${res.remaining}, Reset: ${res.reset}s)`);
    } else {
      console.log(`Request #${index + 1}: Unexpected Status: ${res.status}`);
    }
  });

  console.log('\n--- First Wave Summary ---');
  console.log(`Total Requests: 20`);
  console.log(`Allowed: ${allowedCount}`);
  console.log(`Denied (Rate-Limited): ${deniedCount}`);
  if (errorCount > 0) {
    console.log(`Errors: ${errorCount}`);
  }

  console.log('\nWaiting 3 seconds for token refill (refill_rate = 5 tokens/second)...');
  await new Promise(resolve => setTimeout(resolve, 3000));

  console.log('Sending follow-up request to verify refill...');
  const followUp = await sendRequest();

  console.log('\n--- Refill Test Summary ---');
  if (followUp.error) {
    console.error(`Follow-up request failed: ${followUp.error}`);
  } else {
    console.log(`Status: ${followUp.status}`);
    console.log(`Allowed: ${followUp.allowed}`);
    console.log(`Remaining: ${followUp.remaining}`);
    console.log(`Limit: ${followUp.limit}`);
    console.log(`Reset Seconds: ${followUp.reset}s`);
    if (followUp.status === 200) {
      console.log('Success: Refill verification passed! Tokens have refilled.');
    } else {
      console.log('Fail: Tokens have not refilled.');
    }
  }
}

runTest();
