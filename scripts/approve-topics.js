const { loadTopicsFile, saveTopicsFile } = require('../src/topics');

function getArgValue(flag) {
  const prefix = `${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

function main() {
  const data = loadTopicsFile();
  const listOnly = process.argv.includes('--list');
  const approveAll = process.argv.includes('--all');
  const idsArg = getArgValue('--ids');
  const nextArg = getArgValue('--next');

  if (listOnly || (!approveAll && !idsArg && !nextArg)) {
    const approved = data.topics.filter((t) => t.approved && !t.posted);
    const posted = data.topics.filter((t) => t.posted);
    const unapproved = data.topics.filter((t) => !t.approved && !t.posted);

    console.log(`Topics summary: total=${data.topics.length}, posted=${posted.length}, approved_unposted=${approved.length}, unapproved=${unapproved.length}`);
    console.log('\nUsage:');
    console.log('  node scripts/approve-topics.js --ids=2,11,21   # approve specific topic IDs');
    console.log('  node scripts/approve-topics.js --next=10       # approve next 10 unposted topics');
    console.log('  node scripts/approve-topics.js --all           # approve all remaining unposted topics');
    return;
  }

  let count = 0;
  if (approveAll) {
    for (const t of data.topics) {
      if (!t.posted && !t.approved) {
        t.approved = true;
        count++;
      }
    }
  } else if (idsArg) {
    const idSet = new Set(idsArg.split(',').map((s) => Number(s.trim())).filter(Boolean));
    for (const t of data.topics) {
      if (idSet.has(Number(t.id)) && !t.approved) {
        t.approved = true;
        count++;
      }
    }
  } else if (nextArg) {
    const limit = Math.max(1, Number(nextArg) || 0);
    for (const t of data.topics) {
      if (count >= limit) break;
      if (!t.posted && !t.approved) {
        t.approved = true;
        count++;
      }
    }
  }

  saveTopicsFile(data);
  const ready = data.topics.filter((t) => t.approved && !t.posted).length;
  console.log(`Approved ${count} topic(s). Ready unposted approved topics: ${ready}`);
}

main();
