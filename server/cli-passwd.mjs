import readline from 'node:readline';
import { setPassword } from './auth.mjs';

function readHiddenLine(promptText) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });

    const stdoutMuted = true;
    const origWrite = rl._writeToOutput.bind(rl);
    rl._writeToOutput = (str) => {
      if (stdoutMuted && !str.includes(promptText)) {
        // Mask password characters
        if (str.includes('\n') || str.includes('\r')) {
          origWrite('\n');
        }
        return;
      }
      origWrite(str);
    };

    rl.question(promptText, (answer) => {
      rl.close();
      resolve(answer);
    });

    rl.on('SIGINT', () => {
      rl.close();
      reject(new Error('已取消设置密码。'));
    });
  });
}

function readFromStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => {
      const line = data.split(/\r?\n/)[0] ?? '';
      resolve(line);
    });
    process.stdin.on('error', reject);
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--stdin')) {
    const pw = await readFromStdin();
    setPassword(pw);
    console.log('WebOS 登录密码已更新。');
    return;
  }

  if (!process.stdin.isTTY) {
    console.error('当前不是交互式终端。请在终端中运行此命令，或使用 --stdin 参数传入密码。');
    process.exit(1);
  }

  const pw1 = await readHiddenLine('请输入新的 WebOS 登录密码（至少 6 位）：');
  if (pw1.length < 6) {
    console.error('错误：密码长度至少需要 6 个字符。');
    process.exit(1);
  }
  const pw2 = await readHiddenLine('请再次输入以确认密码：');
  if (pw1 !== pw2) {
    console.error('错误：两次输入的密码不一致。');
    process.exit(1);
  }

  setPassword(pw1);
  console.log('WebOS 登录密码已成功设置并加密保存！');
}

main().catch((err) => {
  console.error(err?.message || '设置密码失败。');
  process.exit(1);
});
