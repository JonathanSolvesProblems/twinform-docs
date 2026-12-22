// What a client script uses that the ServiceNow stand-in cannot run, or that parity does not compare.
// Read from the code, comments and strings left out, so it does not depend on which branch ran.

const CODE = (src) => String(src || '')
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
  .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, "''");

const UNSEEN = [
  // Who the requester is can be carried over (requester() in a rule); what roles they have cannot.
  [/\bg_user\s*\.\s*(?!userID\b)/, 'the requester\'s roles or name (g_user)'],
  [/\bset(?:Timeout|Interval)\s*\(/, 'a timer'],
  [/\bconfirm\s*\(|\bspModal\b/, 'a question to the requester (confirm)'],
  [/\bGlideAjax\b|\bGlideRecord\b|\bgetReference\s*\(|\bg_scratchpad\b/, 'a call to the server'],
  [/\b(?:showFieldMsg|add(?:Error|Info|Warning)Message|showErrorBox)\s*\(|(?<![.\w])alert\s*\(/, 'a message to the requester'],
  [/\bsetLabel(?:Of)?\s*\(/, 'a change to a question\'s wording'],
  [/\b(?:add|remove)Option\s*\(|\bclearOptions\s*\(/, 'changes to a list of choices'],
  [/\b(?:top|window|document|location)\s*\.|\bjQuery\b|\$j?\s*\(/, 'the web page itself'],
];

export const unseenIn = (script) => { const code = CODE(script); return UNSEEN.filter(([re]) => re.test(code)).map(([, what]) => what); };
