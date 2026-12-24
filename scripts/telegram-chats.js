try { process.loadEnvFile(); } catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
if (!token || !/^\d+:[A-Za-z0-9_-]+$/.test(token)) {
  console.error('Set TELEGRAM_BOT_TOKEN in your local .env file.');
  process.exitCode = 1;
} else {
  async function telegram(method) {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    return response.json();
  }

  try {
    const result = await telegram('getUpdates');
    if (result.error_code === 409) {
      console.error('Telegram cannot list updates while a webhook or another bot listener is active.');
      process.exitCode = 1;
    } else if (result.ok !== true) {
      console.error('Telegram rejected the request. Check the bot token.');
      process.exitCode = 1;
    } else {
      const chats = new Map();
      for (const update of result.result) {
        const message = update.message ?? update.channel_post ?? update.edited_message ?? update.edited_channel_post;
        const membership = update.my_chat_member;
        const joined = ['member', 'administrator', 'creator'].includes(membership?.new_chat_member?.status);
        const chat = message?.chat ?? (joined ? membership.chat : null);
        if (chat) chats.set(chat.id, chat.title ?? chat.username ?? chat.first_name ?? chat.type);
      }
      if (!chats.size) {
        const bot = await telegram('getMe').catch(() => null);
        const username = bot?.result?.username;
        const botLink = /^\w+$/.test(username ?? '') ? `https://t.me/${username}` : 'the bot you created in BotFather';
        console.log('Telegram has no recent chat updates for this bot.');
        console.log(`Open ${botLink}, send a fresh /start message, then rerun npm run telegram:chats.`);
      }
      for (const [id, name] of chats) console.log(`${id}  ${name}`);
    }
  } catch {
    console.error('Could not read Telegram updates.');
    process.exitCode = 1;
  }
}
