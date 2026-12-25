/*
 * Phase 6 profile/settings, manager staff accounts and sign-in polish checks.
 *
 *   node scripts/test-profile.js        (also part of `npm test`)
 *
 * No server and no new dependency. The profile navigation and the manager staff
 * list are lifted out of public/assets/js/staff.js and run against a small fake
 * DOM, so section visibility and reset/unlock gating are tested as the code
 * behaves. The rest pins the markup, the password reveal behavior and the
 * desktop/tablet/phone rules.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as passwordReveal from '../public/assets/js/password-reveal.js';

const SCRIPT = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(SCRIPT, '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const staffHtml = read('public/staff.html');
const historyHtml = read('public/history.html');
const printHtml = read('public/print.html');
const staffJs = read('public/assets/js/staff.js');
const historyJs = read('public/assets/js/history.js');
const printJs = read('public/assets/js/print.js');
const baseCss = read('public/assets/css/base.css');
const staffCss = read('public/assets/css/staff.css');
const brandCss = read('public/assets/css/brand.css');

const fails = [];
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  ok    ${name}`);
    return;
  }
  fails.push(`${name}${detail ? ` - ${detail}` : ''}`);
  console.log(`  FAIL  ${name}${detail ? `  ${detail}` : ''}`);
}
function section(title) {
  console.log(`\n${title}`);
}
function sourceOf(pattern) {
  return staffJs.match(pattern)?.[0] ?? '';
}

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c]);

/* ---------------------------------------------------------------- markup */

section('Profile, settings and staff-account markup');

for (const id of [
  'profileSheet', 'profileBack', 'profileBackLabel', 'profileTitle', 'profileNav',
  'profileNavProfile', 'profileNavPreferences', 'profileNavSecurity', 'profileNavStaff',
  'profileNavAccess', 'profileName', 'profileUsername', 'profileAvatar', 'profileRole',
  'profileRoleLabel', 'profileSectionTitle', 'profileLanguageLabel', 'profileLangbar',
  'chimeSw', 'chimeSwLabel', 'chimeState', 'testSoundBtn', 'passwordLabel',
  'forcedPasswordNote', 'passwordForm', 'currentPassword', 'currentPasswordReveal',
  'newPassword', 'newPasswordReveal', 'confirmPassword', 'confirmPasswordReveal',
  'passwordMsg', 'passwordBtn', 'staffAdmin', 'staffAdminLabel', 'staffAdminHint',
  'staffList', 'staffListErrorBox', 'staffListError', 'staffRetry', 'signOutBtn'
]) {
  check(`staff.html keeps #${id}`, staffHtml.includes(`id="${id}"`));
}

const profileMarkup = staffHtml.match(/<div class="sheet" id="profileSheet"[\s\S]*?<\/div>\s*<!-- =+ order composer/)?.[0] ?? '';
check('the profile sheet keeps its dialog role and labelled title',
  /id="profileSheet"[^>]*role="dialog"[^>]*aria-labelledby="profileTitle"/.test(staffHtml)
    && /aria-modal="true"/.test(profileMarkup));
check('the profile sheet carries all five settings sections',
  ['profile', 'preferences', 'security', 'staff', 'access'].every((key) =>
    profileMarkup.includes(`data-profile-section="${key}"`)
      && profileMarkup.includes(`data-profile-panel="${key}"`)));
check('the profile sheet starts with profile current and staff hidden',
  /id="profileNavProfile"[^>]*aria-current="true"/.test(profileMarkup)
    && /data-profile-panel="profile"/.test(profileMarkup)
    && /data-profile-panel="preferences"[^>]*hidden/.test(profileMarkup)
    && /id="staffAdmin"[^>]*hidden/.test(profileMarkup));
check('the profile sheet has a forced-password notice and sign-out section',
  /id="forcedPasswordNote"[^>]*role="status"[^>]*hidden/.test(profileMarkup)
    && /data-profile-panel="access"/.test(profileMarkup)
    && /id="signOutBtn"/.test(profileMarkup));
check('the profile sheet has the three password fields behind the shared reveal control',
  ['currentPassword', 'newPassword', 'confirmPassword'].every((id) =>
    new RegExp(`<input[^>]*type="password"[^>]*id="${id}"`).test(profileMarkup)
      && profileMarkup.includes(`data-reveal-password="${id}"`)));
check('new labels live in one frozen PROFILE_TEXT block',
  /const PROFILE_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/.test(staffJs));
check('new profile copy never uses profit',
  !/profit/i.test(staffHtml + staffJs + brandCss));

/* ------------------------------------------------------- lifted behavior */

section('Profile navigation and staff list behavior');

const profileTextSource = sourceOf(/const PROFILE_TEXT = Object\.freeze\(\{[\s\S]*?\n\}\);/);
const roleLabelsSource = sourceOf(/const ROLE_LABELS = Object\.freeze\(\{[\s\S]*?\n\}\);/);
const profileSectionsSource = sourceOf(/function profileSections\(\) \{[\s\S]*?\n\}/);
const profileInitialSource = sourceOf(/function profileInitial\(name\) \{[\s\S]*?\n\}/);
const setProfileSectionSource = sourceOf(/function setProfileSection\(section\) \{[\s\S]*?\n\}/);
const roleLabelSource = sourceOf(/function roleLabel\(role\) \{[\s\S]*?\n\}/);
const staffBadgesSource = sourceOf(/function staffBadges\(row, locked\) \{[\s\S]*?\n\}/);
const renderStaffListSource = sourceOf(/function renderStaffList\(rows\) \{[\s\S]*?\n\}/);
for (const [name, source] of [
  ['PROFILE_TEXT', profileTextSource],
  ['ROLE_LABELS', roleLabelsSource],
  ['profileSections', profileSectionsSource],
  ['profileInitial', profileInitialSource],
  ['setProfileSection', setProfileSectionSource],
  ['roleLabel', roleLabelSource],
  ['staffBadges', staffBadgesSource],
  ['renderStaffList', renderStaffListSource]
]) {
  check(`${name} is present`, source.length > 0);
}

const PROFILE_TEXT = new Function(`${profileTextSource}\nreturn PROFILE_TEXT;`)();
const ROLE_LABELS = new Function(`${roleLabelsSource}\nreturn ROLE_LABELS;`)();
check('PROFILE_TEXT is frozen and carries the new states',
  Object.isFrozen(PROFILE_TEXT)
    && PROFILE_TEXT.active === 'Active'
    && PROFILE_TEXT.resetPassword === 'Reset password'
    && PROFILE_TEXT.forcedPassword.includes('new password'));
check('role labels map every canonical role',
  ROLE_LABELS.waiter === 'Waiter' && ROLE_LABELS.kitchen === 'Kitchen'
    && ROLE_LABELS.manager === 'Manager' && ROLE_LABELS.owner === 'Owner');

const makeProfileHarness = (staff, forcedPassword = false) => {
  const state = { staff, forcedPassword, profileSection: 'profile' };
  const nav = ['profile', 'preferences', 'security', 'staff', 'access'].map((key) => ({
    dataset: { profileSection: key },
    hidden: false,
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; }
  }));
  const panels = ['profile', 'preferences', 'security', 'staff', 'access'].map((key) => ({
    dataset: { profilePanel: key },
    hidden: false
  }));
  const staffAdmin = panels.find((p) => p.dataset.profilePanel === 'staff');
  const profileContent = { scrollTop: 99 };
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-profile-section]') return nav;
      if (selector === '[data-profile-panel]') return panels;
      return [];
    }
  };
  const $ = (id) => (id === 'staffAdmin' ? staffAdmin : id === 'profileContent' ? profileContent : null);
  const api = new Function(
    'state', '$', 'document',
    `${profileSectionsSource}\n${setProfileSectionSource}\nreturn { profileSections, setProfileSection };`
  )(state, $, document);
  return { state, nav, panels, staffAdmin, profileContent, ...api };
};

for (const role of ['waiter', 'kitchen']) {
  const h = makeProfileHarness({ username: role, role });
  check(`${role} profile has no staff-account section`,
    !h.profileSections().includes('staff'));
  h.setProfileSection('staff');
  check(`${role} cannot open the staff-account section by hand`,
    h.state.profileSection === 'profile'
      && h.nav.find((b) => b.dataset.profileSection === 'staff').hidden === true
      && h.staffAdmin.hidden === true);
}
for (const role of ['manager', 'owner']) {
  const h = makeProfileHarness({ username: role, role });
  check(`${role} profile lists its allowed sections`,
    role === 'manager'
      ? h.profileSections().join(',') === 'profile,preferences,security,staff,access'
      : !h.profileSections().includes('staff'));
}
{
  const h = makeProfileHarness({ username: 'manager', role: 'manager' });
  h.setProfileSection('staff');
  check('manager opens staff accounts and sees one panel at a time',
    h.state.profileSection === 'staff'
      && h.staffAdmin.hidden === false
      && h.panels.filter((p) => !p.hidden).length === 1
      && h.nav.find((b) => b.dataset.profileSection === 'staff').attrs['aria-current'] === 'true'
      && h.profileContent.scrollTop === 0);
}
for (const role of ['waiter', 'kitchen', 'manager', 'owner']) {
  const h = makeProfileHarness({ username: role, role }, true);
  h.setProfileSection('preferences');
  check(`forced password change for ${role} shows only security and access`,
    h.state.profileSection === 'security'
      && h.profileSections().join(',') === 'security,access'
      && h.panels.filter((p) => !p.hidden).map((p) => p.dataset.profilePanel).join(',') === 'security');
}

const renderStaffList = new Function(
  'state', '$', 'document', 'escapeHtml', 'copyText', 'PROFILE_TEXT', 'ROLE_LABELS',
  'profileInitial', 'roleLabel', 'staffBadges',
  `${profileInitialSource}\n${roleLabelSource}\n${staffBadgesSource}\n${renderStaffListSource}\nreturn renderStaffList;`
);
const makeStaffHarness = () => {
  const list = {
    innerHTML: '',
    attrs: {},
    children: [],
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    append(node) { this.children.push(node); }
  };
  const errorBox = { hidden: false };
  const document = {
    createElement() {
      return { className: '', dataset: {}, innerHTML: '' };
    }
  };
  const $ = (id) => (id === 'staffList' ? list : id === 'staffListErrorBox' ? errorBox : null);
  const state = { staff: { username: 'makeda', role: 'manager' } };
  const profileInitial = new Function(`${profileInitialSource}\nreturn profileInitial;`)();
  const roleLabel = new Function('ROLE_LABELS', `${roleLabelSource}\nreturn roleLabel;`)(ROLE_LABELS);
  const copyText = (key, fallback) => fallback;
  const staffBadges = new Function(
    'copyText', 'escapeHtml', 'PROFILE_TEXT',
    `${staffBadgesSource}\nreturn staffBadges;`
  )(copyText, escapeHtml, PROFILE_TEXT);
  const render = new Function(
    'state', '$', 'document', 'escapeHtml', 'copyText', 'PROFILE_TEXT', 'ROLE_LABELS',
    'profileInitial', 'roleLabel', 'staffBadges',
    `${renderStaffListSource}\nreturn renderStaffList;`
  )(state, $, document, escapeHtml, copyText, PROFILE_TEXT, ROLE_LABELS,
    profileInitial, roleLabel, staffBadges);
  return { list, errorBox, state, render };
};

const managerRow = {
  username: 'makeda', name: 'Makeda Manager', role: 'manager',
  mustChangePassword: false, lockedUntil: null
};
const waiterRow = {
  username: 'winta', name: 'Winta Waiter', role: 'waiter',
  mustChangePassword: false, lockedUntil: null
};
const lockedKitchenRow = {
  username: 'kebede', name: 'Kebede Kitchen', role: 'kitchen',
  mustChangePassword: true, lockedUntil: new Date(Date.now() + 600000).toISOString()
};
const ownerRow = {
  username: 'omar', name: 'Omar Owner', role: 'owner',
  mustChangePassword: false, lockedUntil: null
};
const otherManagerRow = {
  username: 'hana', name: 'Hana Manager', role: 'manager',
  mustChangePassword: false, lockedUntil: null
};
{
  const h = makeStaffHarness();
  h.render([managerRow, waiterRow, lockedKitchenRow, ownerRow, otherManagerRow]);
  const rows = h.list.children;
  check('manager staff list renders one row per account', rows.length === 5);
  check('staff rows carry clear role badges',
    rows.every((row, i) => row.innerHTML.includes(
      ['Manager', 'Waiter', 'Kitchen', 'Owner', 'Manager'][i]
    )));
  check('self manager is marked You and has no reset or unlock action',
    rows[0].innerHTML.includes(PROFILE_TEXT.you)
      && !rows[0].innerHTML.includes('data-reset')
      && !rows[0].innerHTML.includes('data-unlock'));
  check('another manager has no reset or unlock action',
    !rows[4].innerHTML.includes('data-reset') && !rows[4].innerHTML.includes('data-unlock'));
  check('owner is marked view only with no reset or unlock action',
    rows[3].innerHTML.includes(PROFILE_TEXT.viewOnly)
      && !rows[3].innerHTML.includes('data-reset')
      && !rows[3].innerHTML.includes('data-unlock'));
  check('active waiter has Reset password and no Unlock',
    rows[1].innerHTML.includes('data-reset="winta"')
      && rows[1].innerHTML.includes(PROFILE_TEXT.resetPassword)
      && rows[1].innerHTML.includes(PROFILE_TEXT.active)
      && !rows[1].innerHTML.includes('data-unlock'));
  check('locked kitchen account shows Locked, must-change and both actions',
    rows[2].innerHTML.includes('data-reset="kebede"')
      && rows[2].innerHTML.includes('data-unlock="kebede"')
      && rows[2].innerHTML.includes('badge--locked')
      && rows[2].innerHTML.includes('Must change password')
      && !rows[2].innerHTML.includes('badge--active'));
  check('staff actions carry per-person accessible names',
    rows[1].innerHTML.includes('Reset password for Winta Waiter')
      && rows[2].innerHTML.includes('Unlock account for Kebede Kitchen'));
  h.render([]);
  check('empty staff list keeps the existing no-staff message',
    h.list.innerHTML.includes('No staff accounts.'));
  check('staff list loading and error states are present',
    /function renderStaffLoading\(\) \{[\s\S]*?aria-busy/.test(staffJs)
      && /function renderStaffError\(\) \{[\s\S]*?PROFILE_TEXT\.loadStaffError/.test(staffJs)
      && PROFILE_TEXT.loadStaffError === 'Could not load staff accounts.'
      && staffJs.includes("$('staffRetry').addEventListener('click', loadStaffList)"));
}
const adminSource = staffJs.slice(
  staffJs.indexOf('/* ------------------------------------------------------- staff controls */'),
  staffJs.indexOf('/* ------------------------------------------------------------------ composer */')
);
check('staff list reset and unlock keep the existing server routes and gating',
  staffJs.includes("row.role === 'waiter' || row.role === 'kitchen'")
    && staffJs.includes('/reset-password`')
    && staffJs.includes('/unlock`')
    && /data-reset=/.test(renderStaffListSource)
    && /data-unlock=/.test(renderStaffListSource));
check('staff controls add no account creation or deletion call',
  !/create-account|new-staff|delete-staff|remove-staff|method:\s*'DELETE'/.test(adminSource)
    && !/createStaff|deleteStaff|removeStaff/.test(staffJs));

/* ------------------------------------------------------ password reveals */

section('Password reveal selection, aria and visibility behavior');

const revealButton = () => {
  const attrs = new Map();
  return { attrs, setAttribute(k, v) { attrs.set(k, v); }, getAttribute(k) { return attrs.get(k); } };
};
{
  const input = {
    type: 'password', selectionStart: 2, selectionEnd: 5, scrollLeft: 11,
    focused: false, range: null,
    focus() { this.focused = true; },
    setSelectionRange(a, b) { this.range = [a, b]; }
  };
  const button = revealButton();
  const oldDocument = globalThis.document;
  globalThis.document = { activeElement: input };
  try {
    passwordReveal.setPasswordShown(input, button, true);
    check('showing a focused password preserves its selection and scroll',
      input.type === 'text' && input.focused === true
        && input.range?.[0] === 2 && input.range?.[1] === 5 && input.scrollLeft === 11
        && button.attrs.get('aria-pressed') === 'true'
        && button.attrs.get('aria-label') === 'Hide password');
    passwordReveal.setPasswordShown(input, button, false);
    check('hiding again restores the password field and label',
      input.type === 'password'
        && button.attrs.get('aria-pressed') === 'false'
        && button.attrs.get('aria-label') === 'Show password');
  } finally {
    if (oldDocument === undefined) delete globalThis.document;
    else globalThis.document = oldDocument;
  }
  const unfocused = {
    type: 'password', selectionStart: 1, selectionEnd: 4, scrollLeft: 3,
    focused: false, range: null,
    focus() { this.focused = true; },
    setSelectionRange(a, b) { this.range = [a, b]; }
  };
  const unfocusedButton = revealButton();
  const previous = globalThis.document;
  globalThis.document = { activeElement: unfocusedButton };
  try {
    passwordReveal.setPasswordShown(unfocused, unfocusedButton, true);
    check('toggling the eye keeps selection without stealing focus from the button',
      unfocused.type === 'text' && unfocused.focused === false
        && unfocused.range?.[0] === 1 && unfocused.range?.[1] === 4
        && unfocused.scrollLeft === 3);
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
}
check('password reveal labels remain in the shared frozen constants block',
  Object.isFrozen(passwordReveal.PASSWORD_TEXT)
    && passwordReveal.PASSWORD_TEXT.show === 'Show password'
    && passwordReveal.PASSWORD_TEXT.hide === 'Hide password');
check('all staff password fields keep their reveal controls and start hidden',
  (staffHtml.match(/<input[^>]*type="password"/g) ?? []).length === 4
    && (staffHtml.match(/data-reveal-password=/g) ?? []).length === 4
    && !/<button[^>]*data-reveal-password="[^"]+"[^>]*aria-label=[^>]*>/.test(staffHtml)
    && (historyHtml.match(/data-reveal-password=/g) ?? []).length === 1
    && (printHtml.match(/data-reveal-password=/g) ?? []).length === 1);
check('reveal controls have 44px targets and a visible keyboard focus ring',
  /\.field__reveal \{[\s\S]*?width: 44px;[\s\S]*?height: 44px;/.test(baseCss)
    && /\.field__reveal:focus-visible \{[\s\S]*?outline:/.test(baseCss)
    && /\.login__reveal \{[\s\S]*?width: 44px;[\s\S]*?height: 44px;/.test(staffCss)
    && /\.sheetview \.field__reveal:focus-visible \{[\s\S]*?outline: 3px solid var\(--focus-ring\);/.test(brandCss));
check('each page resets every revealed password when left',
  [staffJs, historyJs, printJs].every((source) =>
    source.includes("window.addEventListener('pagehide', () => passwordReveal.reset())")));
check('switching profile sections and opening sign-out also hide revealed passwords',
  /profileNav'\)\.addEventListener\('click'[\s\S]*?passwordReveal\.reset\(\)/.test(staffJs)
    && /signOutBtn'\)\.addEventListener\('click'[\s\S]*?passwordReveal\.reset\(\)/.test(staffJs));

/* --------------------------------------------------------- sign-in polish */

section('Sign-in surfaces and forced password flow');

check('all three sign-in pages expose labelled username and password fields',
  ['staff.html', 'history.html'].every((name) => {
    const html = read(`public/${name}`);
    return /<label[^>]*for="username"/.test(html) && /<label[^>]*for="password"/.test(html);
  })
    && /<label[^>]*for="user"/.test(printHtml)
    && /<label[^>]*for="pw"/.test(printHtml));
check('sign-in errors are alerts and keep the generic server message',
  [staffHtml, historyHtml, printHtml].every((html) => /role="alert"/.test(html))
    && historyJs.includes('body.error ?? \'That username and password do not match.\'')
    && printJs.includes('body.error ?? \'That username and password do not match.\'')
    && staffJs.includes("err.textContent = ex.message"));
check('sign-in buttons have a signing-in state and reset to the localized label',
  [staffJs, historyJs, printJs].every((source) =>
    source.includes('aria-busy') && source.includes('Signing in…')));
check('forced password change uses the security section, notice and sign out',
  /state\.profileSection = state\.forcedPassword \? 'security' : 'profile'/.test(staffJs)
    && staffJs.includes("$('profileTitle').textContent = forced")
    && staffJs.includes("copyText('staff.setPasswordTitle', 'Set a new password')")
    && staffJs.includes('forcedNote.textContent = forced ? PROFILE_TEXT.forcedPassword :')
    && staffJs.includes('forcedNote.hidden = !forced')
    && staffJs.includes("paintPasswordMessage(message, 'bad')"));
check('sign-out confirmation keeps its dialog and focuses Stay signed in',
  staffHtml.includes('id="signoutDialog"')
    && staffJs.includes("$('signoutTitle').textContent = copyText('staff.signOutTitle', 'Sign out?')")
    && staffJs.includes("$('signoutStay').focus()"));
check('print sign-in adds labels without changing its one reveal field',
  printHtml.includes('id="signinUserLabel"') && printHtml.includes('id="signinPassLabel"')
    && printJs.includes("$('signinUserLabel').textContent = state.i18n.t('staff.username')")
    && printJs.includes("$('signinPassLabel').textContent = state.i18n.t('staff.password')"));

/* ------------------------------------------------------------ stylesheet */

section('Responsive profile, staff cards and sign-in styles');

const phase6Start = brandCss.indexOf('Phase 6 - profile and settings');
const phase6 = phase6Start >= 0 ? brandCss.slice(phase6Start) : '';
check('Phase 6 stylesheet section is present', phase6.length > 0);
check('desktop profile settings uses a side navigation and content pane',
  /\.staff #profileSheet \.profile__body \{[\s\S]*?grid-template-columns: 230px minmax\(0, 1fr\);/.test(phase6)
    && /\.staff #profileSheet \.profile__content \{[\s\S]*?overflow-y: auto;/.test(phase6));
check('tablet collapses navigation to wrapped chips and staff rows to cards',
  /@media \(max-width: 899px\) \{[\s\S]*?\.staff #profileSheet \.profile__nav \{[\s\S]*?flex-wrap: wrap;/.test(phase6)
    && /\.staff #profileSheet \.staffrow \{[\s\S]*?grid-template-areas:[\s\S]*?'who who'[\s\S]*?'role status'/.test(phase6)
    && /\.staff \.staffadmin__head \{\s*display: none;/.test(phase6));
check('phone profile sheet is full height and never overflows sideways',
  /@media \(max-width: 699px\) \{[\s\S]*?\.staff #profileSheet \.sheet__inner\.profile \{[\s\S]*?height: 100dvh;/.test(phase6)
    && !/overflow-x\s*:\s*hidden/.test(phase6)
    && !/overflow-x\s*:\s*hidden/.test(brandCss.slice(brandCss.indexOf('Phase 4')))
    && ![...phase6.matchAll(/(?:^|\n)\s*(?:min-width|width):\s*(\d+)px/g)]
      .some((match) => Number(match[1]) > 350));
check('manager staff actions and profile navigation meet the 44px touch floor',
  /\.staff #profileSheet \.profile__navbtn \{[\s\S]*?min-height: var\(--tap\);/.test(phase6)
    && /\.staff #profileSheet \.staffrow__actions \.plate \{[\s\S]*?min-height: var\(--tap\);/.test(phase6)
    && /\.staff #profileSheet \.profile__signout \{[\s\S]*?min-height: 48px;/.test(phase6)
    && /\.staff #profileSheet \.stafflist__retry \{[\s\S]*?min-height: var\(--tap\);/.test(phase6));
check('profile status badges carry text and symbols, never colour alone',
  /\.staff #profileSheet \.badge--active::before \{[\s\S]*?content: '✓';/.test(phase6)
    && /\.staff #profileSheet \.badge--locked::before \{[\s\S]*?content: '■';/.test(phase6)
    && /\.staff #profileSheet \.profile__notice::before \{[\s\S]*?content: '▲';/.test(phase6));
check('Phase 6 CSS uses shared theme tokens only (no literal hex colours)',
  !/#[0-9a-fA-F]{3,8}\b/.test(phase6));
check('loading spinner respects reduced motion through the shared rule',
  /@media screen and \(prefers-reduced-motion: reduce\)/.test(brandCss));

/* ------------------------------------------------------------------ result */

console.log(`\n  test-profile: ${fails.length === 0 ? 'ok' : `${fails.length} failure(s)`}`);
if (fails.length) {
  for (const fail of fails) console.log(`    FAIL  ${fail}`);
  process.exit(1);
}
