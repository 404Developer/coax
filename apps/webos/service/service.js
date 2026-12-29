const Service = require('webos-service')
const relay = require('./relay')

const service = new Service('app.coaxtv.player.service')
let running = null

service.register('start', (message) => {
  const reply = () => message.respond({ returnValue: true, subscribed: message.isSubscription, port: running.server.address().port, key: running.key })
  // webOS stops idle services; stay up while the app is subscribed.
  if (message.isSubscription) service.activityManager.create('relay', () => {})
  if (running) return reply()
  running = relay()
  running.server.on('error', () => message.respond({ returnValue: false }))
  running.server.listen(0, '127.0.0.1', reply)
})
