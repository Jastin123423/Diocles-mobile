package com.diocres.hardwaresolutions;

import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

@CapacitorPlugin(name = "DiocresMedia")
public class DiocresMediaPlugin extends Plugin {
    private static final String FOLDER_NAME = "Diocres Media";

    @PluginMethod
    public void saveFile(PluginCall call) {
        String rawFileName = call.getString("fileName");
        String base64Data = call.getString("base64Data");
        String mimeType = call.getString("mimeType", "application/pdf");
        boolean openAfterSave = Boolean.TRUE.equals(call.getBoolean("openAfterSave", true));

        if (rawFileName == null || rawFileName.trim().isEmpty()) {
            call.reject("Missing fileName");
            return;
        }
        if (base64Data == null || base64Data.trim().isEmpty()) {
            call.reject("Missing base64Data");
            return;
        }

        // Sanitize filename to prevent invalid path characters
        String safeFileName = rawFileName
            .replaceAll("[\\\\/:*?\"<>|]", "_")
            .trim();
        if (safeFileName.isEmpty()) {
            safeFileName = "document_" + System.currentTimeMillis() + ".pdf";
        }

        // Strip data URI prefix if present
        String cleanBase64 = base64Data;
        int commaIndex = cleanBase64.indexOf(',');
        if (commaIndex != -1 && cleanBase64.substring(0, commaIndex).contains("base64")) {
            cleanBase64 = cleanBase64.substring(commaIndex + 1);
        }

        byte[] fileBytes;
        try {
            fileBytes = Base64.decode(cleanBase64, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            call.reject("Invalid base64 data: " + e.getMessage());
            return;
        }

        Context context = getContext();
        Uri savedUri = null;
        String displayPath = "Downloads/" + FOLDER_NAME + "/" + safeFileName;

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = context.getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeFileName);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
                values.put(
                    MediaStore.MediaColumns.RELATIVE_PATH,
                    Environment.DIRECTORY_DOWNLOADS + File.separator + FOLDER_NAME
                );
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                savedUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (savedUri == null) {
                    throw new IOException("Failed to create MediaStore entry in Downloads/" + FOLDER_NAME);
                }

                try (OutputStream out = resolver.openOutputStream(savedUri)) {
                    if (out == null) {
                        throw new IOException("Failed to open output stream for " + safeFileName);
                    }
                    out.write(fileBytes);
                    out.flush();
                } catch (Exception writeErr) {
                    resolver.delete(savedUri, null, null);
                    throw writeErr;
                }

                ContentValues completeValues = new ContentValues();
                completeValues.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(savedUri, completeValues, null, null);
            } else {
                File baseDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                File targetDir = new File(baseDir, FOLDER_NAME);
                boolean dirReady = targetDir.exists() || targetDir.mkdirs();

                if (!dirReady || !targetDir.canWrite()) {
                    File appBase = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    targetDir = new File(appBase != null ? appBase : context.getFilesDir(), FOLDER_NAME);
                    if (!targetDir.exists()) {
                        targetDir.mkdirs();
                    }
                    displayPath = FOLDER_NAME + "/" + safeFileName;
                }

                File outFile = new File(targetDir, safeFileName);
                // Avoid silently clobbering by appending timestamp if locked
                if (outFile.exists() && !outFile.delete()) {
                    int dot = safeFileName.lastIndexOf('.');
                    String base = dot > 0 ? safeFileName.substring(0, dot) : safeFileName;
                    String ext = dot > 0 ? safeFileName.substring(dot) : "";
                    outFile = new File(targetDir, base + "_" + System.currentTimeMillis() + ext);
                    displayPath = "Downloads/" + FOLDER_NAME + "/" + outFile.getName();
                }

                try (FileOutputStream fos = new FileOutputStream(outFile)) {
                    fos.write(fileBytes);
                    fos.flush();
                }

                MediaScannerConnection.scanFile(
                    context,
                    new String[] { outFile.getAbsolutePath() },
                    new String[] { mimeType },
                    null
                );

                savedUri = FileProvider.getUriForFile(
                    context,
                    context.getPackageName() + ".fileprovider",
                    outFile
                );
            }
        } catch (Exception e) {
            call.reject("Could not save file to " + FOLDER_NAME + ": " + e.getMessage());
            return;
        }

        boolean opened = false;
        String openError = null;

        if (openAfterSave && savedUri != null) {
            Intent viewIntent = new Intent(Intent.ACTION_VIEW);
            viewIntent.setDataAndType(savedUri, mimeType);
            viewIntent.addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK
            );

            try {
                if (getActivity() != null) {
                    getActivity().startActivity(viewIntent);
                } else {
                    context.startActivity(viewIntent);
                }
                opened = true;
            } catch (ActivityNotFoundException noApp) {
                try {
                    Intent chooser = Intent.createChooser(viewIntent, "Open " + safeFileName);
                    chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(chooser);
                    opened = true;
                } catch (Exception e) {
                    openError = "No app installed to open " + mimeType;
                }
            } catch (Exception e) {
                openError = e.getMessage();
            }
        }

        JSObject ret = new JSObject();
        ret.put("success", true);
        ret.put("fileName", safeFileName);
        ret.put("folder", FOLDER_NAME);
        ret.put("path", displayPath);
        ret.put("uri", savedUri != null ? savedUri.toString() : "");
        ret.put("opened", opened);
        if (openError != null) {
            ret.put("openError", openError);
        }
        call.resolve(ret);
    }
}
