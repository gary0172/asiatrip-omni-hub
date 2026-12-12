package com.gary0172.asiatrip;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.widget.Toast;

/** 接收 PackageInstaller 的安裝結果：需要使用者確認時開啟系統安裝畫面。 */
public class InstallReceiver extends BroadcastReceiver {

    @SuppressWarnings("deprecation")
    @Override
    public void onReceive(Context ctx, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        switch (status) {
            case PackageInstaller.STATUS_PENDING_USER_ACTION: {
                Intent confirm = Build.VERSION.SDK_INT >= 33
                        ? intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                        : intent.getParcelableExtra(Intent.EXTRA_INTENT);
                if (confirm != null) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(confirm);
                }
                break;
            }
            case PackageInstaller.STATUS_SUCCESS:
                break;
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                Toast.makeText(ctx, "已取消安裝更新", Toast.LENGTH_SHORT).show();
                break;
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
                Toast.makeText(ctx, "更新失敗：新版簽章與目前安裝的版本不同，請先解除安裝舊版再安裝新版",
                        Toast.LENGTH_LONG).show();
                break;
            default: {
                String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                Toast.makeText(ctx, "更新安裝失敗" + (msg != null ? "：" + msg : ""), Toast.LENGTH_LONG).show();
            }
        }
    }
}
