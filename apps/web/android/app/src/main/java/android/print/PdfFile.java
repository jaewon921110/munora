package android.print;

import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import java.io.File;
import java.io.IOException;

// 인쇄 어댑터의 결과를 파일로 받는다. 콜백 두 개의 생성자는 android.print 패키지 안에서만 부를 수 있어 이 파일만 여기에 둔다.
// 인쇄 창을 거치지 않을 뿐 인쇄와 같은 엔진이라 쪽 나눔이 인쇄본과 같다.
public final class PdfFile {
    public interface Done {
        // 성공이면 error가 null이다
        void done(String error);
    }

    private PdfFile() {}

    public static void write(PrintDocumentAdapter adapter, PrintAttributes attributes, File file, Done result) {
        // 인쇄 창이 하는 순서(onStart → onLayout → onWrite → onFinish)를 그대로 따른다. onFinish를 빼면 다음 쓰기가 "pending"으로 죽는다
        Done done = (error) -> {
            adapter.onFinish();
            result.done(error);
        };
        adapter.onStart();
        adapter.onLayout(null, attributes, null, new PrintDocumentAdapter.LayoutResultCallback() {
            @Override
            public void onLayoutFinished(PrintDocumentInfo info, boolean changed) {
                final ParcelFileDescriptor out;
                try {
                    out = ParcelFileDescriptor.open(file,
                        ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_TRUNCATE | ParcelFileDescriptor.MODE_READ_WRITE);
                } catch (IOException e) {
                    done.done("open");
                    return;
                }
                adapter.onWrite(new PageRange[] { PageRange.ALL_PAGES }, out, new CancellationSignal(), new PrintDocumentAdapter.WriteResultCallback() {
                    @Override
                    public void onWriteFinished(PageRange[] pages) {
                        finish(out, null, done);
                    }

                    @Override
                    public void onWriteFailed(CharSequence error) {
                        finish(out, "write", done);
                    }
                });
            }

            @Override
            public void onLayoutFailed(CharSequence error) {
                done.done("layout");
            }
        }, null);
    }

    private static void finish(ParcelFileDescriptor out, String error, Done done) {
        try {
            out.close();
        } catch (IOException e) {
            done.done("close");
            return;
        }
        done.done(error);
    }
}
