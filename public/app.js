const $ = (s) => document.querySelector(s);
let state = "queued",
  offset = 0,
  version = 0;
const tabs = {
  queued: "Queued",
  running: "Running",
  scheduled: "Scheduled",
  failed: "Failed · DLQ",
  completed: "Completed",
};
async function api(path, body) {
  const r = await fetch(
    "/jobs" + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  if (!r.ok)
    throw Error(
      (await r.json().catch(() => ({}))).error ||
        "Request failed (" + r.status + ")",
    );
  return r.json();
}
function button(text, fn) {
  const b = document.createElement("button");
  b.textContent = text;
  b.onclick = async () => {
    try {
      await fn();
    } catch (e) {
      $("#error").textContent = e.message;
    }
  };
  return b;
}
function show(key) {
  state = key;
  offset = 0;
  refresh();
}
for (const [key, label] of Object.entries(tabs)) {
  const tab = button(label, () => show(key));
  tab.id = key;
  $("nav").append(tab);
}
async function refresh() {
  const current = ++version;
  try {
    const { jobs, totals } = await api("?state=" + state + "&offset=" + offset);
    // Discard responses for tabs the operator has already left.
    if (current !== version) return;
    if (!jobs.length && offset) {
      offset = Math.max(0, offset - 25);
      return refresh();
    }
    $("#health").textContent = "● Connected";
    for (const [key, label] of Object.entries(tabs)) {
      const tab = $("#" + key);
      tab.textContent = label + "  " + totals[key];
      tab.setAttribute("aria-pressed", String(key === state));
    }
    const table = $("tbody");
    table.replaceChildren();
    if (!jobs.length) {
      const cell = table.insertRow().insertCell();
      cell.colSpan = 6;
      cell.textContent = "No jobs in this view";
    }
    for (const job of jobs) {
      const row = table.insertRow();
      for (const value of [
        "#" + job.id,
        job.type,
        job.priority,
        job.attemptsMade + " / " + job.attempts,
        new Date(job.created).toLocaleString(),
      ])
        row.insertCell().textContent = value;
      const actions = row.insertCell();
      actions.append(
        button("Inspect", async () => {
          $("pre").textContent = JSON.stringify(
            await api("/" + job.id),
            null,
            2,
          );
          $("#detail").showModal();
        }),
      );
      if (state === "failed")
        actions.append(
          button("Retry", async () => {
            await api("/" + job.id + "/retry", {});
            $("#error").textContent = "";
            refresh();
          }),
        );
    }
    $("#prev").disabled = !offset;
    $("#next").disabled = offset + 25 >= totals[state];
    $("#range").textContent = jobs.length
      ? offset + 1 + "–" + (offset + jobs.length) + " of " + totals[state]
      : "0 jobs";
  } catch {
    if (current === version)
      $("#health").textContent = "Offline · reconnecting";
  }
}
$("#prev").onclick = () => {
  offset -= 25;
  refresh();
};
$("#next").onclick = () => {
  offset += 25;
  refresh();
};
$("#new").onclick = () => $("#create").showModal();
$("#detail button").onclick = () => $("#detail").close();
$("form button").onclick = () => $("#create").close();
$("form").onsubmit = async (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.target));
  data.priority = Number(data.priority);
  data.attempts = Number(data.attempts);
  if (data.runAt) data.runAt = new Date(data.runAt).toISOString();
  else delete data.runAt;
  $("form p").textContent = "";
  $("button[type=submit]").disabled = true;
  try {
    await api("", data);
    $("#create").close();
    show(data.runAt ? "scheduled" : "queued");
  } catch (err) {
    $("form p").textContent = err.message;
  } finally {
    $("button[type=submit]").disabled = false;
  }
};
refresh();
setInterval(refresh, 2500);
