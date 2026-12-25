(() => {
  if (location.pathname !== '/account/' || window.cloustraWorkspaceLogin) return
  const workspace = document.getElementById('workspace')
  if (!workspace) return
  window.cloustraWorkspaceLogin = true
  // The deployed portal clears this list with replaceChildren after login.
  const devices = document.getElementById('devices')
  if (devices && !devices.replaceChildren) {
    devices.replaceChildren = function (...children) {
      this.textContent = ''
      this.append(...children)
    }
  }
  let followLogin = location.hash === '#workspace-login'
  const credentials = document.getElementById('credentials')
  if (credentials) credentials.addEventListener('submit', () => { followLogin = true })
  const activation = document.getElementById('activation')
  const recovery = document.getElementById('recovery')
  const ready = () => followLogin && !workspace.hidden && activation && activation.hidden && recovery && recovery.hidden
  const notice = document.createElement('p')
  notice.setAttribute('role', 'status')
  const retry = document.createElement('button')
  retry.textContent = '重新进入开发工作台'
  retry.hidden = true
  workspace.append(notice, retry)
  let checking = false
  async function enter() {
    if (!ready() || checking) return
    checking = true
    retry.hidden = true
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(), 10000)
    try {
      const response = await fetch('/api/account/session', {
        credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'X-Cloustra-Account': '1' }, signal: controller.signal
      })
      if (!response.ok) throw Error(response.status === 403 ? '此帐号无权访问这台主机。' :
        response.status === 401 ? '登录已失效，请退出后重新登录。' : '暂时无法确认主机连接。')
      const session = await response.json()
      if (!ready()) return
      const ownsHost = session.development === true && session.account && session.account.activation === 'active' &&
        Array.isArray(session.hosts) && session.hosts.some(host => host.id === session.hostId && host.developmentUrl === location.origin + '/')
      if (!ownsHost) throw Error('此帐号尚未获得此开发工作台的访问权限。')
      observer.disconnect()
      location.replace('/')
    } catch (error) {
      notice.textContent = controller.signal.aborted ? '连接主机超时，请重新进入开发工作台。' : error.message || '暂时无法确认主机连接。'
      retry.hidden = false
    } finally {
      clearTimeout(deadline)
      checking = false
    }
  }
  const observer = new MutationObserver(enter)
  for (const id of ['workspace', 'activation', 'recovery']) {
    const element = document.getElementById(id)
    if (element) observer.observe(element, { attributes: true, attributeFilter: ['hidden'] })
  }
  retry.onclick = enter
  enter()
})()
